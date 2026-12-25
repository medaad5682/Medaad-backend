import { supabase } from '../../../../lib/core/supabaseClient';
import { checkUserAccessWindows } from '../../../../lib/auth/authHelperWindows'; // 1. استيراد الحارس

export default async (req, res) => {
  // 2. التحقق الأمني الشامل
  const isAuthorized = await checkUserAccessWindows(req);
  if (!isAuthorized) {
      return res.status(401).json({ error: 'Unauthorized Access' });
  }

  // 3. استخدام المعرف الآمن (المحقون بعد فك التوكن)
  const userId = req.headers['x-user-id'];

  try {
      // جلب الطلبات الخاصة بهذا المستخدم
      const { data, error } = await supabase
          .from('subscription_requests')
          // ✅ تم إضافة actual_paid_price لجلب السعر بعد الخصم
          .select('id, created_at, status, course_title, total_price, actual_paid_price, rejection_reason, user_note')
          .eq('user_id', userId)
          .order('created_at', { ascending: false });

      if (error) throw error;

      // ✅ تجهيز البيانات وإضافة مؤشر واضح يحدد ما إذا تم استخدام خصم أم لا
      const enrichedData = data.map(request => ({
          ...request,
          has_discount: request.actual_paid_price !== null && request.actual_paid_price < request.total_price
      }));

      return res.status(200).json(enrichedData);
  } catch (err) {
      return res.status(500).json({ error: err.message });
  }
};
