import { supabase } from '../../../lib/core/supabaseClient';
import { verifyTeacher } from '../../../lib/teachers/teacherAuth';
import { notifyStudentSubscriptionDecision, notifyStudentsManualActivation } from '../../../lib/push/notifyHelper';
import { buildGrantTimestamps, isExemptFromExpiry, isAccessRowActive } from '../../../lib/access/accessExpiryHelper';
import { buildManualActivationNote } from '../../../lib/requests/manualActivationNote'; // 📝 ملاحظة المدرس عند التفعيل
import { findForeignGrantItems } from '../../../lib/requests/requestItemsGuard'; // 🔒 منع منح محتوى مدرس آخر

// ============================================================
// 🔐 نطاق المشرف (moderator) في التفعيل والسحب — مضمّن في هذا الملف
// ============================================================
// المدرس (role = 'teacher') يتحكم في كل محتواه كما كان دائماً.
// المشرف يتحكم في التفعيل/السحب وقبول/رفض الطلبات **فقط** للمحتوى المفعّل على
// حسابه هو (user_course_access / user_subject_access)، ولا يرى أي تفاصيل
// لكورسات المدرس الأخرى. سحب صلاحية كورس من المشرف يخرج هذا الكورس (وموادّه)
// من نطاقه فوراً.

/**
 * يجلب ما يملكه المشرف فعلياً (صفوف نشطة فقط، بنفس منطق get-app-init-data).
 * subjectIds تشمل: المواد المفعّلة منفردة + كل مواد الكورسات المفعّلة كاملة.
 * يرمي خطأ عند فشل القراءة (fail-closed: لا نسمح بشيء لو لم نتحقق).
 */
async function getModeratorGrantScope(userId) {
  const [courseRes, subjectRes] = await Promise.all([
    supabase.from('user_course_access').select('course_id, expires_at').eq('user_id', userId),
    supabase.from('user_subject_access').select('subject_id, expires_at').eq('user_id', userId),
  ]);
  if (courseRes.error) throw courseRes.error;
  if (subjectRes.error) throw subjectRes.error;

  const courseIds = new Set((courseRes.data || []).filter(isAccessRowActive).map(r => String(r.course_id)));
  const subjectIds = new Set((subjectRes.data || []).filter(isAccessRowActive).map(r => String(r.subject_id)));

  if (courseIds.size > 0) {
    const { data: viaCourse, error } = await supabase.from('subjects').select('id').in('course_id', [...courseIds]);
    if (error) throw error;
    (viaCourse || []).forEach(r => subjectIds.add(String(r.id)));
  }

  return { courseIds, subjectIds };
}

const grantableOnly = (items) =>
  (Array.isArray(items) ? items : []).filter(i => i && (i.type === 'course' || i.type === 'subject'));

/** (متزامن) العناصر الخارجة عن نطاق المشرف. */
function getOutOfScopeItems(scope, items) {
  return grantableOnly(items).filter(i =>
    i.type === 'course' ? !scope.courseIds.has(String(i.id)) : !scope.subjectIds.has(String(i.id))
  );
}

/** (متزامن) هل القائمة فيها عنصر واحد على الأقل وكلها داخل نطاق المشرف؟ */
function itemsFullyInScope(scope, items) {
  const g = grantableOnly(items);
  return g.length > 0 && getOutOfScopeItems(scope, g).length === 0;
}

/** العناصر التي لا يحق للحساب الحالي التحكم فيها (مدرس: دائماً []). */
async function findUngrantableItems(auth, items = []) {
  if (auth?.role !== 'moderator') return [];
  const grantable = grantableOnly(items);
  if (grantable.length === 0) return [];
  const scope = await getModeratorGrantScope(auth.userId);
  return getOutOfScopeItems(scope, grantable);
}

export default async (req, res) => {
  // 1. التحقق من صلاحية المعلم
  const auth = await verifyTeacher(req);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });

  const teacherId = auth.teacherId;

  // =================================================================
  // GET: جلب البيانات
  // =================================================================
  if (req.method === 'GET') {
    // ✅ إضافة status و page و limit من الاستعلام (لدعم التبويبات والصفحات)
    const { mode, query, status = 'pending', page = 1, limit = 10 } = req.query;

    try {
      // ✅ 1. وضع جديد: جلب محتوى المعلم فقط (للقوائم المنسدلة عند الإضافة)
      if (mode === 'my_content') {
        const { data: content, error } = await supabase
          .from('courses')
          .select(`
            id, 
            title, 
            subjects (id, title)
          `)
          .eq('teacher_id', teacherId);

        if (error) throw error;

        // 🔐 المشرف يرى فقط ما يستطيع تفعيله: كورساته المفعّلة (بكل موادها)،
        //    أو الكورسات التي يملك بعض موادها فقط (بتلك المواد فقط).
        if (auth.role === 'moderator') {
          const scope = await getModeratorGrantScope(auth.userId);
          const visible = (content || []).flatMap(course => {
            if (scope.courseIds.has(String(course.id))) return [course];
            const ownedSubjects = (course.subjects || []).filter(sub => scope.subjectIds.has(String(sub.id)));
            return ownedSubjects.length > 0 ? [{ ...course, subjects: ownedSubjects }] : [];
          });
          return res.status(200).json(visible);
        }

        return res.status(200).json(content);
      }

      // 🅰️ الوضع الثاني: جلب الطلبات (Requests) مع الفلترة والصفحات
      // ⛔ تم حذف المنطق القديم: كان يجلب *كل* صفوف subscription_requests على
      // مستوى المنصة بأكملها لهذه الحالة (status)، ثم يفلترها في JS لتخص هذا
      // المعلم فقط (بمطابقة teacher_id أو مسح requested_data)، ثم يقتطع صفحة
      // من النتيجة بـ slice(). الآن الفلترة + الترقيم + العدّ كلها داخل
      // Postgres عبر get_teacher_requests_page (انظر sql/teacher_requests_page.sql).
      if (mode === 'requests') {
        // 🔐 المشرف: نعرض فقط الطلبات التي **كل** عناصرها (كورسات/مواد) داخل نطاقه المفعّل.
        //    أي طلب يمس كورساً آخر للمدرس يُخفى كاملاً (لا تفاصيل، ولا يُحتسب في العدد).
        //    الفلترة هنا في JS (الـ RPC لا يعرف نطاق المشرف) على دفعات بسقف أمان.
        if (auth.role === 'moderator') {
          const scope = await getModeratorGrantScope(auth.userId);
          const pageNum = Math.max(parseInt(page, 10) || 1, 1);
          const limitNum = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 100);
          const startIndex = (pageNum - 1) * limitNum;

          const BATCH = 500;
          const MAX_SCAN = 5000;
          const visible = [];
          for (let from = 0; from < MAX_SCAN; from += BATCH) {
            let q = supabase.from('subscription_requests').select('*')
              .eq('teacher_id', teacherId)
              .order('created_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, from + BATCH - 1);
            if (status) q = q.eq('status', status);
            const { data: rows, error: rowsErr } = await q;
            if (rowsErr) throw rowsErr;
            if (!rows || rows.length === 0) break;
            for (const r of rows) {
              if (itemsFullyInScope(scope, r.requested_data)) {
                const { password_hash, ...safe } = r; // لا نُرسل هاش كلمة المرور أبداً
                visible.push(safe);
              }
            }
            if (rows.length < BATCH) break;
          }
          return res.status(200).json({ data: visible.slice(startIndex, startIndex + limitNum), count: visible.length });
        }

        // أ) نجلب أرقام الكورسات والمواد المملوكة للمعلم (لازمة فقط كحل احتياطي
        // للطلبات القديمة التي لا تحمل teacher_id — انظر التعليق داخل الدالة)
        const { data: myCourses } = await supabase
          .from('courses')
          .select('id')
          .eq('teacher_id', teacherId);

        const myCourseIds = myCourses?.map(c => c.id) || [];

        const { data: mySubjects } = await supabase
          .from('subjects')
          .select('id')
          .in('course_id', myCourseIds);

        const mySubjectIds = mySubjects?.map(s => s.id) || [];

        // ب) استعلام واحد داخل Postgres: يحدد طلبات هذا المعلم + يطبّق الحالة
        // + يرتب + يقتطع الصفحة + يحسب الإجمالي — بدل تحميل طلبات المنصة كاملة.
        const pageNum = Math.max(parseInt(page, 10) || 1, 1);
        const limitNum = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 100);
        const startIndex = (pageNum - 1) * limitNum;

        const { data: rpcData, error: rpcError } = await supabase.rpc('get_teacher_requests_page', {
          p_teacher_id: teacherId,
          p_course_ids: myCourseIds,
          p_subject_ids: mySubjectIds,
          p_status: status || null,
          p_limit: limitNum,
          p_offset: startIndex
        });
        if (rpcError) throw rpcError;

        // ✅ إرجاع البيانات في نفس الشكل القديم {data, count} لدعم عرض الصفحات
        return res.status(200).json({
           data: rpcData?.data || [],
           count: Number(rpcData?.total) || 0
        });
      }

      // 🅱️ الوضع الثالث: البحث عن طالب (Search Student)
      if (mode === 'search') {
        if (!query || query.trim().length < 3) {
            return res.status(400).json({ error: 'Search query too short' });
        }

        // أ) البحث عن المستخدم
        const { data: student, error: userError } = await supabase
          .from('users')
          .select('id, first_name, username, phone, created_at, is_blocked')
          .eq('role', 'student')
          .or(`username.eq.${query},phone.eq.${query}`)
          .maybeSingle();
        
        if (userError) throw userError;
        
        if (!student) return res.status(404).json({ error: 'Student not found' });

        // ب) جلب صلاحيات الكورسات
        const { data: coursesAccess } = await supabase
          .from('user_course_access')
          .select('course_id, courses!inner(id, title, teacher_id)')
          .eq('user_id', student.id)
          .eq('courses.teacher_id', teacherId);

        // ج) جلب صلاحيات المواد
        const { data: subjectsAccess } = await supabase
          .from('user_subject_access')
          .select('subject_id, subjects!inner(id, title, courses!inner(id, title, teacher_id))')
          .eq('user_id', student.id)
          .eq('subjects.courses.teacher_id', teacherId);

        // تنسيق البيانات
        const formattedAccess = [
            ...(coursesAccess || []).map(c => ({
                id: c.course_id,
                title: c.courses.title,
                type: 'course',
                subtitle: 'كورس كامل'
            })),
            ...(subjectsAccess || []).map(s => ({
                id: s.subject_id,
                title: s.subjects.title,
                type: 'subject',
                subtitle: `مادة في: ${s.subjects.courses.title}`
            }))
        ];

        // 🔐 المشرف يرى فقط صلاحيات الطالب على الكورسات/المواد داخل نطاقه
        let visibleAccess = formattedAccess;
        if (auth.role === 'moderator') {
          const scope = await getModeratorGrantScope(auth.userId);
          visibleAccess = formattedAccess.filter(a =>
            a.type === 'course' ? scope.courseIds.has(String(a.id)) : scope.subjectIds.has(String(a.id))
          );
        }

        return res.status(200).json({ 
          student, 
          access: visibleAccess 
        });
      }

      return res.status(400).json({ error: 'Invalid mode' });

    } catch (err) {
      console.error("Teacher Students API Error:", err);
      return res.status(500).json({ error: err.message });
    }
  }

  // =================================================================
  // POST: تنفيذ الإجراءات
  // =================================================================
  if (req.method === 'POST') {
    const { action, payload } = req.body; 

    try {
      // 1️⃣ معالجة طلبات الاشتراك (Handle Request)
      if (action === 'handle_request') {
         const { requestId, decision, rejectionReason } = payload;
         
         const { data: reqData, error: fetchErr } = await supabase
            .from('subscription_requests')
            .select('*')
            .eq('id', requestId)
            .single();
         
         if (fetchErr || !reqData) return res.status(404).json({ error: 'Request not found' });

         const { data: myCourses } = await supabase.from('courses').select('id').eq('teacher_id', teacherId);
         const myCourseIds = myCourses?.map(c => c.id) || [];
         const { data: mySubjects } = await supabase.from('subjects').select('id').in('course_id', myCourseIds);
         const mySubjectIds = mySubjects?.map(s => s.id) || [];

         const items = reqData.requested_data || [];
         // 🔒 كان .some() يكفي ليملك المدرس الطلب كله ثم يمنح "كل" العناصر (حتى لمدرسين آخرين).
         //    الآن: الطلب طلبي إذا كان مسجلاً باسمي، أو قديماً بلا teacher_id وكل عناصره تخصني.
         const foreignItems = await findForeignGrantItems(teacherId, items);
         const hasGrantable = items.some(i => i && (i.type === 'course' || i.type === 'subject'));
         const isMyRequest = (reqData.teacher_id === teacherId) ||
             ((reqData.teacher_id === null || reqData.teacher_id === undefined) && hasGrantable && foreignItems.length === 0);

         if (!isMyRequest) {
             return res.status(403).json({ error: '⛔ Access Denied: Not your content.' });
         }

         // 🔐 المشرف لا يقبل ولا يرفض طلباً إلا لو كل عناصره داخل نطاقه المفعّل.
         //    رسالة عامة بدون أي تفاصيل عن الكورسات الأخرى. (المدرس غير متأثر)
         if (auth.role === 'moderator') {
             const scope = await getModeratorGrantScope(auth.userId);
             if (!itemsFullyInScope(scope, items)) {
                 return res.status(403).json({ error: '⛔ هذا الطلب غير متاح لحسابك كمشرف.' });
             }
         }

         if (decision === 'reject') {
             await supabase.from('subscription_requests')
                 // 🕒 وقت الطلب يتحدّث لوقت اتخاذ القرار (رفض)
                 .update({ status: 'rejected', rejection_reason: rejectionReason || 'تم الرفض', created_at: new Date().toISOString() })
                 .eq('id', requestId);
                 
             // ♻️ التعديل الجديد: إعادة تفعيل كود الخصم (إن وُجد) لكي يتمكن الطالب من استخدامه مجدداً
             if (reqData.discount_code_id) {
                 await supabase.from('discount_codes')
                   .update({ is_used: false })
                   .eq('id', reqData.discount_code_id);
             }

             // 🔔 إشعار الطالب بالرفض
             await notifyStudentSubscriptionDecision({
                 userId: reqData.user_id,
                 decision: 'reject',
                 courseTitle: reqData.course_title,
                 rejectionReason: rejectionReason || 'تم الرفض',
                 requestId: reqData.id,
                 senderRole: 'teacher'
             });

             return res.status(200).json({ success: true, message: 'Rejected' });
         }

         if (decision === 'approve') {
             // 🔒 لا نمنح إلا محتوى هذا المدرس (أو فريقه إن كان قائداً) — الطلب المختلط يُرفض فقط
             if (foreignItems.length > 0) {
                 console.warn(`🚨 [teacher/students] approve blocked: request=${requestId} teacher=${teacherId} foreignItems=${JSON.stringify(foreignItems.map(i => `${i.type}:${i.id}`))}`);
                 return res.status(403).json({ error: 'هذا الطلب يحتوي على محتوى لا يخص حسابك، ولا يمكن قبوله. يمكنك رفضه.' });
             }

             let targetUserId = reqData.user_id;
             if (!targetUserId) {
                 const { data: existingUser } = await supabase.from('users').select('id').eq('username', reqData.user_username).maybeSingle();
                 if (existingUser) targetUserId = existingUser.id;
                 else {
                     const { data: newUser } = await supabase.from('users').insert({
                         username: reqData.user_username, password: reqData.password_hash,
                         first_name: reqData.user_name, phone: reqData.phone, role: 'student'
                     }).select('id').single();
                     targetUserId = newUser.id;
                 }
             }

             // 🎓 المدرسون/المشرفون يحصلون دائماً على وصول مدى الحياة
             const { data: targetUserRoleRow } = await supabase.from('users').select('role').eq('id', targetUserId).maybeSingle();
             const exemptFromExpiry = isExemptFromExpiry(targetUserRoleRow?.role);

             for (const item of items) {
                 if (item.type === 'course') {
                     // ⏳ حساب تاريخ انتهاء الصلاحية بناءً على مدة الكورس عند لحظة المنح
                     const { granted_at, expires_at } = await buildGrantTimestamps(item.id, null);
                     await supabase.from('user_course_access').upsert({ user_id: targetUserId, course_id: item.id, granted_at, expires_at: exemptFromExpiry ? null : expires_at }, { onConflict: 'user_id, course_id' });
                 } else if (item.type === 'subject') {
                     const { granted_at, expires_at } = await buildGrantTimestamps(null, item.id);
                     await supabase.from('user_subject_access').upsert({ user_id: targetUserId, subject_id: item.id, granted_at, expires_at: exemptFromExpiry ? null : expires_at }, { onConflict: 'user_id, subject_id' });
                 }
             }

             // 🕒 وقت الطلب يتحدّث لوقت اتخاذ القرار (قبول)
             await supabase.from('subscription_requests').update({ status: 'approved', user_id: targetUserId, created_at: new Date().toISOString() }).eq('id', requestId);

             // 🔔 إشعار الطالب بالقبول
             await notifyStudentSubscriptionDecision({
                 userId: targetUserId,
                 decision: 'approve',
                 courseTitle: reqData.course_title,
                 requestId: reqData.id,
                 senderRole: 'teacher'
             });

             return res.status(200).json({ success: true, message: 'Approved' });
         }
      }

      // 2️⃣ التحكم المباشر (Manage Access)
      if (action === 'manage_access') {
         const { studentId, type, itemId, allow, note } = payload;
         
         // أ) التحقق من الملكية وجلب تفاصيل السعر والعنوان
         let isOwner = false;
         let contentTitle = '';
         let contentPrice = 0;

         if (type === 'course') {
             const { data } = await supabase
                .from('courses')
                .select('teacher_id, title, price') // ✅ جلب السعر والعنوان
                .eq('id', itemId)
                .single();
             
             if (data && data.teacher_id === teacherId) {
                isOwner = true;
                contentTitle = data.title;
                contentPrice = data.price || 0;
             }

         } else if (type === 'subject') {
             const { data } = await supabase
                .from('subjects')
                .select('title, price, courses(teacher_id, title)') // ✅ جلب السعر والعنوان
                .eq('id', itemId)
                .single();
             
             if (data && data.courses && data.courses.teacher_id === teacherId) {
                isOwner = true;
                contentTitle = `${data.title} (${data.courses.title})`;
                contentPrice = data.price || 0;
             }
         }

         if (!isOwner) return res.status(403).json({ error: '⛔ لا تملك هذا المحتوى' });

         // 🔐 التفعيل والسحب: المشرف لا يتحكم إلا في المحتوى المفعّل على حسابه (المدرس غير متأثر).
         //    الفحص قبل أي كتابة (سجل مالي/صلاحية/إشعار/حذف).
         {
            const notMine = await findUngrantableItems(auth, [{ type, id: itemId }]);
            if (notMine.length > 0) {
               return res.status(403).json({ error: '⛔ لا يمكنك التحكم في محتوى غير مفعّل على حسابك كمشرف' });
            }
         }

         // ب) التنفيذ
         if (allow) {
            // ✅ خطوة 1: جلب بيانات الطالب لإنشاء السجل
            const { data: studentUser } = await supabase
                .from('users')
                .select('username, first_name, phone, role')
                .eq('id', studentId)
                .single();

            if (studentUser) {
                // ✅ خطوة 2: تسجيل العملية مالياً في subscription_requests
                await supabase.from('subscription_requests').insert({
                    user_id: studentId,
                    teacher_id: teacherId,
                    status: 'approved', // مقبول فوراً
                    total_price: contentPrice, // السعر لحساب الأرباح
                    actual_paid_price: contentPrice, // يتم تسجيله أيضاً هنا
                    user_name: studentUser.first_name,
                    user_username: studentUser.username,
                    phone: studentUser.phone,
                    course_title: contentTitle, // اسم المحتوى
                    requested_data: [{ // تخزين تفاصيل المحتوى
                        id: itemId,
                        type: type,
                        title: contentTitle,
                        price: contentPrice
                    }],
                    // 📝 ملاحظة المدرس الاختيارية (payload.note) تُضاف في سطر ثانٍ
                    user_note: buildManualActivationNote('تم التفعيل يدوياً بواسطة المعلم من لوحة التحكم', note)
                });
            }

            // ✅ خطوة 3: منح الصلاحية فعلياً
            // ⏳ حساب تاريخ انتهاء الصلاحية بناءً على مدة الكورس/المادة عند لحظة المنح
            // 🎓 المدرسون/المشرفون يحصلون دائماً على وصول مدى الحياة
            const { granted_at, expires_at } = type === 'course'
                ? await buildGrantTimestamps(itemId, null)
                : await buildGrantTimestamps(null, itemId);
            const exemptFromExpiry = isExemptFromExpiry(studentUser?.role);

            await supabase.from(type === 'course' ? 'user_course_access' : 'user_subject_access')
               .upsert({ user_id: studentId, [`${type}_id`]: itemId, granted_at, expires_at: exemptFromExpiry ? null : expires_at }, { onConflict: `user_id, ${type}_id` });

            // 🔔 إشعار الطالب بالتفعيل اليدوي من التطبيق
            await notifyStudentsManualActivation({
                activations: [{ userId: studentId, title: contentTitle }],
                senderRole: 'teacher'
            });

         } else {
            // حالة الحذف (إلغاء الصلاحية)
            await supabase.from(type === 'course' ? 'user_course_access' : 'user_subject_access')
               .delete()
               .eq('user_id', studentId)
               .eq(`${type}_id`, itemId);
         }
         return res.status(200).json({ success: true });
      }

      return res.status(400).json({ error: 'Unknown Action' });

    } catch (err) {
      console.error("Teacher Action Error:", err);
      return res.status(500).json({ error: err.message });
    }
  }

  return res.status(405).json({ message: 'Method Not Allowed' });
};
