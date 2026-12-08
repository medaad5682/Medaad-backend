// pages/api/dashboard/super/teams.js
// ============================================================
// 👥 Superadmin: Teacher teams management (Feature: teacher teams + packages)
// ============================================================
// NOT the "فريق العمل" (moderators) feature in pages/api/*/teacher/team.js —
// this manages teams of TEACHER profiles (teachers.team_id -> teacher_teams),
// one of whom is the leader (teacher_teams.leader_teacher_id). See
// lib/teamHelper.js for the read-side helpers other endpoints use.
//
// GET  -> lists every team with its members and each member's billing
//         method, plus the list of teachers not currently in any team
//         (for the "add teacher" / "pick a leader" pickers on the page).
//
// POST -> action-based, same style as pages/api/dashboard/super/courses.js:
//   { action: 'create_team', name, leaderTeacherId }
//   { action: 'rename_team', teamId, name }
//   { action: 'delete_team', teamId, force }
//       force: true required if the team still has course_packages —
//       otherwise responds 409 with a count so the UI can confirm first.
//   { action: 'add_teacher', teamId, teacherId }
//   { action: 'remove_teacher', teamId, teacherId }
//       Blocked for the current leader — reassign the leader first.
//   { action: 'set_leader', teamId, teacherId }
//       teacherId must already be a member of the team. The new leader's
//       billing_method is switched to 'course_price' (per product decision:
//       a leader's report is always calculated with the course-price
//       method today). Changes the PRIMARY leader only; if the chosen
//       teacher was a co-leader he is removed from teacher_team_leaders
//       (no duplicates). The old primary leader becomes a normal member.
//   { action: 'add_co_leader', teamId, teacherId }
//       Adds an ADDITIONAL leader (teacher_team_leaders). Same abilities as
//       the primary leader. Must already be a member, must not be the
//       primary leader. billing_method -> 'course_price'.
//   { action: 'remove_co_leader', teamId, teacherId }
//       Demotes a co-leader back to a normal member (stays in the team).
//   remove_teacher is blocked for co-leaders as well as the primary leader.
// ============================================================

import { supabase } from '../../../../lib/core/supabaseClient';
import { requireSuperAdmin } from '../../../../lib/auth/dashboardHelper';

export default async function handler(req, res) {
  const authResult = await requireSuperAdmin(req, res);
  if (authResult.error) return;

  if (req.method === 'GET') return handleGet(req, res);
  if (req.method === 'POST') return handlePost(req, res);

  return res.status(405).json({ error: 'Method not allowed' });
}

// ============================================================
// GET — every team + members, and the unassigned-teachers pool
// ============================================================
async function handleGet(req, res) {
  try {
    const { data: teams, error: teamsError } = await supabase
      .from('teacher_teams')
      .select('id, name, leader_teacher_id, created_at')
      .order('created_at', { ascending: false });
    if (teamsError) throw teamsError;

    const { data: allTeachers, error: teachersError } = await supabase
      .from('teachers')
      .select('id, name, team_id, billing_method')
      .order('name', { ascending: true });
    if (teachersError) throw teachersError;

    const teamIds = (teams || []).map(t => t.id);
    const { data: packages, error: packagesError } = teamIds.length
      ? await supabase.from('course_packages').select('id, team_id').in('team_id', teamIds)
      : { data: [] };
    if (packagesError) throw packagesError;

    const packagesCountByTeam = new Map();
    for (const p of packages || []) {
      packagesCountByTeam.set(p.team_id, (packagesCountByTeam.get(p.team_id) || 0) + 1);
    }

    // co-leaders (table may not exist yet if the migration wasn't run)
    const coLeadersByTeam = new Map();
    if (teamIds.length) {
      const { data: coRows, error: coError } = await supabase
        .from('teacher_team_leaders')
        .select('team_id, teacher_id')
        .in('team_id', teamIds);
      if (!coError) {
        for (const r of coRows || []) {
          if (!coLeadersByTeam.has(r.team_id)) coLeadersByTeam.set(r.team_id, []);
          coLeadersByTeam.get(r.team_id).push(r.teacher_id);
        }
      }
    }

    const structured = (teams || []).map(team => {
      const members = (allTeachers || []).filter(t => t.team_id === team.id);
      const leader = members.find(t => String(t.id) === String(team.leader_teacher_id));
      const coLeaderIds = (coLeadersByTeam.get(team.id) || []).filter(id => members.some(m => String(m.id) === String(id)));
      return {
        id: team.id,
        name: team.name,
        created_at: team.created_at,
        leader_teacher_id: team.leader_teacher_id,
        leader_name: leader ? leader.name : null,
        co_leader_ids: coLeaderIds,
        co_leader_names: members.filter(m => coLeaderIds.some(id => String(id) === String(m.id))).map(m => m.name),
        members: members.map(m => ({ id: m.id, name: m.name, billing_method: m.billing_method })),
        packages_count: packagesCountByTeam.get(team.id) || 0,
      };
    });

    const unassignedTeachers = (allTeachers || [])
      .filter(t => !t.team_id)
      .map(t => ({ id: t.id, name: t.name }));

    return res.status(200).json({ teams: structured, unassignedTeachers });
  } catch (error) {
    console.error('❌ [dashboard/super/teams][GET]', error.message);
    return res.status(500).json({ error: error.message });
  }
}

// ============================================================
// POST — action dispatch
// ============================================================
async function handlePost(req, res) {
  const { action } = req.body || {};

  try {
    if (action === 'create_team') return await createTeam(req, res);
    if (action === 'rename_team') return await renameTeam(req, res);
    if (action === 'delete_team') return await deleteTeam(req, res);
    if (action === 'add_teacher') return await addTeacher(req, res);
    if (action === 'remove_teacher') return await removeTeacher(req, res);
    if (action === 'set_leader') return await setLeader(req, res);
    if (action === 'add_co_leader') return await addCoLeader(req, res);
    if (action === 'remove_co_leader') return await removeCoLeader(req, res);
    return res.status(400).json({ error: 'إجراء غير معروف (action)' });
  } catch (error) {
    console.error('❌ [dashboard/super/teams][POST]', error.message);
    return res.status(500).json({ error: error.message });
  }
}

async function createTeam(req, res) {
  const { name, leaderTeacherId } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: 'اسم الفريق مطلوب' });
  if (!leaderTeacherId) return res.status(400).json({ error: 'يجب اختيار قائد للفريق' });

  const { data: leader, error: leaderError } = await supabase
    .from('teachers')
    .select('id, team_id')
    .eq('id', leaderTeacherId)
    .maybeSingle();
  if (leaderError) throw leaderError;
  if (!leader) return res.status(404).json({ error: 'المدرس المختار كقائد غير موجود' });
  if (leader.team_id) return res.status(400).json({ error: 'هذا المدرس منضم لفريق آخر بالفعل' });

  const { data: team, error: teamError } = await supabase
    .from('teacher_teams')
    .insert({ name: name.trim(), leader_teacher_id: leaderTeacherId })
    .select('id, name, leader_teacher_id, created_at')
    .single();
  if (teamError) throw teamError;

  const { error: updateError } = await supabase
    .from('teachers')
    .update({ team_id: team.id, billing_method: 'course_price' })
    .eq('id', leaderTeacherId);

  if (updateError) {
    // تراجع: حذف الفريق في حال فشل ربط القائد به
    await supabase.from('teacher_teams').delete().eq('id', team.id);
    throw updateError;
  }

  return res.status(200).json({ success: true, team });
}

async function renameTeam(req, res) {
  const { teamId, name } = req.body || {};
  if (!teamId) return res.status(400).json({ error: 'teamId مطلوب' });
  if (!name || !name.trim()) return res.status(400).json({ error: 'اسم الفريق مطلوب' });

  const { data, error } = await supabase
    .from('teacher_teams')
    .update({ name: name.trim() })
    .eq('id', teamId)
    .select('id, name')
    .maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ error: 'الفريق غير موجود' });

  return res.status(200).json({ success: true, team: data });
}

async function deleteTeam(req, res) {
  const { teamId, force } = req.body || {};
  if (!teamId) return res.status(400).json({ error: 'teamId مطلوب' });

  const { data: team, error: teamError } = await supabase
    .from('teacher_teams')
    .select('id, name')
    .eq('id', teamId)
    .maybeSingle();
  if (teamError) throw teamError;
  if (!team) return res.status(404).json({ error: 'الفريق غير موجود' });

  const { count: packagesCount, error: countError } = await supabase
    .from('course_packages')
    .select('id', { count: 'exact', head: true })
    .eq('team_id', teamId);
  if (countError) throw countError;

  if (packagesCount > 0 && !force) {
    return res.status(409).json({
      error: `هذا الفريق لديه ${packagesCount} باقة/باقات. سيتم حذفها أيضاً عند تأكيد الحذف.`,
      requiresConfirm: true,
      packagesCount,
    });
  }

  // teachers.team_id -> ON DELETE SET NULL, course_packages.team_id -> ON DELETE CASCADE,
  // both handled automatically by the DB once the team row is gone.
  const { error: deleteError } = await supabase.from('teacher_teams').delete().eq('id', teamId);
  if (deleteError) throw deleteError;

  return res.status(200).json({ success: true, message: `تم حذف فريق "${team.name}"` });
}

async function addTeacher(req, res) {
  const { teamId, teacherId } = req.body || {};
  if (!teamId || !teacherId) return res.status(400).json({ error: 'teamId و teacherId مطلوبان' });

  const { data: team, error: teamError } = await supabase
    .from('teacher_teams')
    .select('id')
    .eq('id', teamId)
    .maybeSingle();
  if (teamError) throw teamError;
  if (!team) return res.status(404).json({ error: 'الفريق غير موجود' });

  const { data: teacher, error: teacherError } = await supabase
    .from('teachers')
    .select('id, team_id')
    .eq('id', teacherId)
    .maybeSingle();
  if (teacherError) throw teacherError;
  if (!teacher) return res.status(404).json({ error: 'المدرس غير موجود' });
  if (teacher.team_id) return res.status(400).json({ error: 'هذا المدرس منضم لفريق آخر بالفعل' });

  const { error: updateError } = await supabase
    .from('teachers')
    .update({ team_id: teamId })
    .eq('id', teacherId);
  if (updateError) throw updateError;

  return res.status(200).json({ success: true });
}

async function removeTeacher(req, res) {
  const { teamId, teacherId } = req.body || {};
  if (!teamId || !teacherId) return res.status(400).json({ error: 'teamId و teacherId مطلوبان' });

  const { data: team, error: teamError } = await supabase
    .from('teacher_teams')
    .select('id, leader_teacher_id')
    .eq('id', teamId)
    .maybeSingle();
  if (teamError) throw teamError;
  if (!team) return res.status(404).json({ error: 'الفريق غير موجود' });

  if (String(team.leader_teacher_id) === String(teacherId)) {
    return res.status(400).json({ error: 'لا يمكن إزالة قائد الفريق. يجب تعيين قائد آخر أولاً.' });
  }

  const { data: coLeaderRow } = await supabase
    .from('teacher_team_leaders')
    .select('teacher_id')
    .eq('team_id', teamId)
    .eq('teacher_id', teacherId)
    .maybeSingle();
  if (coLeaderRow) {
    return res.status(400).json({ error: 'هذا المدرس قائد مشارك. أزل صفة القيادة عنه أولاً ثم احذفه من الفريق.' });
  }

  const { error: updateError } = await supabase
    .from('teachers')
    .update({ team_id: null })
    .eq('id', teacherId)
    .eq('team_id', teamId);
  if (updateError) throw updateError;

  return res.status(200).json({ success: true });
}

async function setLeader(req, res) {
  const { teamId, teacherId } = req.body || {};
  if (!teamId || !teacherId) return res.status(400).json({ error: 'teamId و teacherId مطلوبان' });

  const { data: teacher, error: teacherError } = await supabase
    .from('teachers')
    .select('id, team_id')
    .eq('id', teacherId)
    .maybeSingle();
  if (teacherError) throw teacherError;
  if (!teacher) return res.status(404).json({ error: 'المدرس غير موجود' });
  if (String(teacher.team_id) !== String(teamId)) {
    return res.status(400).json({ error: 'يجب أن يكون المدرس عضواً في الفريق أولاً' });
  }

  const { data: team, error: updateTeamError } = await supabase
    .from('teacher_teams')
    .update({ leader_teacher_id: teacherId })
    .eq('id', teamId)
    .select('id, name, leader_teacher_id')
    .maybeSingle();
  if (updateTeamError) throw updateTeamError;
  if (!team) return res.status(404).json({ error: 'الفريق غير موجود' });

  // القائد الجديد يُحسب دائماً بطريقة "سعر الكورس" حالياً (قرار المنتج).
  const { error: billingError } = await supabase
    .from('teachers')
    .update({ billing_method: 'course_price' })
    .eq('id', teacherId);
  if (billingError) throw billingError;

  // لو كان قائداً مشاركاً، نشيله من جدول القادة المشاركين عشان ميتكررش
  // (تجاهل الخطأ لو الجدول لسه مش موجود).
  await supabase
    .from('teacher_team_leaders')
    .delete()
    .eq('team_id', teamId)
    .eq('teacher_id', teacherId);

  return res.status(200).json({ success: true, team });
}

async function addCoLeader(req, res) {
  const { teamId, teacherId } = req.body || {};
  if (!teamId || !teacherId) return res.status(400).json({ error: 'teamId و teacherId مطلوبان' });

  const { data: team, error: teamError } = await supabase
    .from('teacher_teams')
    .select('id, leader_teacher_id')
    .eq('id', teamId)
    .maybeSingle();
  if (teamError) throw teamError;
  if (!team) return res.status(404).json({ error: 'الفريق غير موجود' });

  if (String(team.leader_teacher_id) === String(teacherId)) {
    return res.status(400).json({ error: 'هذا المدرس هو القائد الأساسي بالفعل' });
  }

  const { data: teacher, error: teacherError } = await supabase
    .from('teachers')
    .select('id, team_id')
    .eq('id', teacherId)
    .maybeSingle();
  if (teacherError) throw teacherError;
  if (!teacher) return res.status(404).json({ error: 'المدرس غير موجود' });
  if (String(teacher.team_id) !== String(teamId)) {
    return res.status(400).json({ error: 'يجب أن يكون المدرس عضواً في الفريق أولاً' });
  }

  const { data: existing, error: existingError } = await supabase
    .from('teacher_team_leaders')
    .select('teacher_id')
    .eq('team_id', teamId)
    .eq('teacher_id', teacherId)
    .maybeSingle();
  if (existingError) {
    return res.status(500).json({ error: 'جدول القادة المشاركين غير موجود. شغّل ملف الـ SQL الخاص بالقادة المشاركين أولاً.' });
  }
  if (existing) return res.status(400).json({ error: 'هذا المدرس قائد مشارك بالفعل' });

  const { error: insertError } = await supabase
    .from('teacher_team_leaders')
    .insert({ team_id: teamId, teacher_id: teacherId });
  if (insertError) throw insertError;

  // حساب الباقات في teacherBillingHelper موجود في فرع course_price فقط،
  // فلازم القائد المشارك يتحوّل لنفس الطريقة (زي القائد الأساسي).
  const { error: billingError } = await supabase
    .from('teachers')
    .update({ billing_method: 'course_price' })
    .eq('id', teacherId);
  if (billingError) {
    // تراجع: لا نترك قائداً مشاركاً بطريقة حساب غير مناسبة
    await supabase.from('teacher_team_leaders').delete().eq('team_id', teamId).eq('teacher_id', teacherId);
    throw billingError;
  }

  return res.status(200).json({ success: true });
}

async function removeCoLeader(req, res) {
  const { teamId, teacherId } = req.body || {};
  if (!teamId || !teacherId) return res.status(400).json({ error: 'teamId و teacherId مطلوبان' });

  const { data, error } = await supabase
    .from('teacher_team_leaders')
    .delete()
    .eq('team_id', teamId)
    .eq('teacher_id', teacherId)
    .select('teacher_id');
  if (error) throw error;
  if (!data || data.length === 0) return res.status(404).json({ error: 'هذا المدرس ليس قائداً مشاركاً في الفريق' });

  // يفضل عضو عادي في الفريق، وطريقة حسابه المالية بتفضل زي ما هي (الأدمن يغيّرها من صفحة المدرسين).
  return res.status(200).json({ success: true });
}
