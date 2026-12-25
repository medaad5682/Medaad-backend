import { supabase } from '../../../../lib/core/supabaseClient';
import { checkUserAccessWindows } from '../../../../lib/auth/authHelperWindows';
import { invalidateUserCaches } from '../../../../lib/access/accessCache';

export default async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ message: 'Method Not Allowed' });
  }

  const isAuthorized = await checkUserAccessWindows(req);

  if (!isAuthorized) {
    return res.status(401).json({ success: false, message: 'Unauthorized access' });
  }

  const userId = req.headers['x-user-id'];

  if (userId) {
    try {
      // 🪟 بنصفّر توكن الويندوز فقط — جلسة الموبايل تفضل شغالة
      await supabase
        .from('users')
        .update({ windows_jwt_token: null })
        .eq('id', userId);

      invalidateUserCaches(userId);

      console.log(`✅ [Windows] User ${userId} logged out and token revoked.`);
    } catch (err) {
      console.error('❌ Logout (windows) DB Error:', err.message);
    }
  }

  return res.status(200).json({ success: true, message: 'Logged out successfully' });
};
