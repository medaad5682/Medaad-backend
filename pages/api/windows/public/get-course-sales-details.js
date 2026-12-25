import { supabase } from '../../../../lib/core/supabaseClient';
import jwt from 'jsonwebtoken';
import { isAccessRowActive } from '../../../../lib/access/accessExpiryHelper';
import { getAccessRows } from '../../../../lib/access/accessCache';
import { isWindowsAppRequest, softWindowsUserId } from '../../../../lib/auth/authHelperWindows'; // 🪟 x-app-secret + x-platform فقط

export default async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ message: 'Method Not Allowed' });

  if (!isWindowsAppRequest(req)) {
    return res.status(403).json({ error: 'Invalid app signature' });
  }

  const { courseCode } = req.query;
  if (!courseCode) return res.status(400).json({ error: 'Missing Course Code' });

  // فحص ناعم (Soft Check) للتعرف على المستخدم إن وُجد — نسمح للزوار بالدخول
  let userId = null;
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    // 🔒 المطابقة ضد بصمة الجهاز في الداتابيز (التوكن مفيهوش deviceId). غير صالح = زائر.
    userId = await softWindowsUserId(req);
  }

  try {
    const { data: course, error: courseError } = await supabase
      .from('courses')
      .select(`
        id, title, price, description, code,
        teacher:teachers (
            id, name, bio, specialty,
            payment_details
        ),
        subjects (id, title, price, sort_order)
      `)
      .eq('code', courseCode)
      .single();

    if (courseError || !course) return res.status(404).json({ error: 'Course not found' });

    // معلومات الدفع — عرض فقط على Windows (لا توجد شاشة Checkout)
    const rawDetails = course.teacher?.payment_details || {};

    const firstCash = (Array.isArray(rawDetails.cash_numbers) && rawDetails.cash_numbers.length > 0)
      ? rawDetails.cash_numbers[0]
      : '';

    const firstInstaNum = (Array.isArray(rawDetails.instapay_numbers) && rawDetails.instapay_numbers.length > 0)
      ? rawDetails.instapay_numbers[0]
      : '';

    const firstInstaLink = (Array.isArray(rawDetails.instapay_links) && rawDetails.instapay_links.length > 0)
      ? rawDetails.instapay_links[0]
      : '';

    const paymentInfo = {
      vodafone_cash_number: firstCash,
      instapay_number: firstInstaNum,
      instapay_link: firstInstaLink,
      ownerName: course.teacher?.name || 'Admin',
      all_details: rawDetails
    };

    let ownedCourse = false;
    let ownedSubjects = new Set();

    if (userId) {
      const computeOwnership = (rows) => {
        let oc = false;
        const os = new Set();

        const cAccess = rows.courseMap.get(String(course.id));
        if (cAccess && isAccessRowActive(cAccess)) oc = true;

        (course.subjects || []).forEach(sub => {
          const sAccess = rows.subjectMap.get(String(sub.id));
          if (sAccess && isAccessRowActive(sAccess)) os.add(sub.id);
        });
        return { oc, os };
      };

      const { rows, fromCache } = await getAccessRows(userId);

      if (rows) {
        let result = computeOwnership(rows);

        if (!result.oc && fromCache) {
          const fresh = await getAccessRows(userId, { fresh: true });
          if (fresh.rows) result = computeOwnership(fresh.rows);
        }

        ownedCourse = result.oc;
        ownedSubjects = result.os;
      }
    }

    return res.status(200).json({
      ...course,
      subjects: course.subjects.sort((a, b) => a.sort_order - b.sort_order).map(s => ({
        ...s,
        isOwned: ownedCourse || ownedSubjects.has(s.id)
      })),
      isOwned: ownedCourse,
      paymentInfo: paymentInfo
    });

  } catch (err) {
    console.error('Error in windows/get-course-sales-details:', err);
    return res.status(500).json({ error: err.message });
  }
};
