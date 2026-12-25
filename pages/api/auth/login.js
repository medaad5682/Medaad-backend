import { supabase } from '../../../lib/core/supabaseClient';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { BASE_URL } from '../../../lib/core/config'; // ✅ 1. استيراد ملف الإعدادات الموحد
import admin from '../../../lib/core/firebaseAdmin'; // ✅ إضافة استيراد فايربيز آدمن للتحقق
import { verifyClientAttestation } from '../../../lib/auth/clientAttestation'; // 🆕 App Check / هواوي / القائمة البيضاء
import { invalidateUserCaches } from '../../../lib/access/accessCache'; // 🗄️ إبطال الكاش (cacheConfig.js)
import { sanitizeDeviceInfo } from '../../../lib/auth/deviceInfo'; // 📱 تفاصيل جهاز المستخدم

export default async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ message: 'Method Not Allowed' });

  const { identifier, password, deviceId, deviceInfo } = req.body;

  try {
    // 0. البحث المبكر عن المستخدم (قبل بوابة App Check) حتى نستطيع مطابقة
    //    القائمة البيضاء بناءً على user_id الحقيقي بدلاً من device_id.
    //    نفس هذا الاستعلام كان سيُنفذ لاحقاً على أي حال، فقط قدّمناه للأمام.
    // 🆕 السماح بتسجيل الدخول عبر اسم المستخدم أو الهاتف أو البريد الإلكتروني
    //    (نفس منطق تحديد الحساب المستخدم في send-otp.js لصفحة استرجاع كلمة المرور)
    const normalizedIdentifier = (identifier || '').toString().replace(/[\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, '').trim();
    const identifierForEmail = normalizedIdentifier.toLowerCase().replace(/[(),]/g, '');
    const identifierSafe = normalizedIdentifier.replace(/[(),]/g, '');

    const { data: user } = await supabase
      .from('users')
      .select('id, password, first_name, username, is_admin, is_blocked, role, teacher_profile_id, failed_attempts, lockout_until') 
      .or(`username.eq.${identifierSafe},phone.eq.${identifierSafe},email.eq.${identifierForEmail}`)
      .maybeSingle();

    // 🚀 =========================================================
    // 🚀 التحقق من Firebase App Check أولاً لمنع هجمات البوتات (Brute-force/Spam)
    // 🚀 🆕 + مراعاة القائمة البيضاء اليدوية (بناءً على user_id)
    // 🚀 =========================================================
    const appCheckResult = await verifyClientAttestation(
      req,
      [user?.id],
      'Login API',
      { deviceId } // 🆕 توكن هواوي يُربط ببصمة الجهاز المرسلة في الـ body
    );

    if (!appCheckResult.ok) {
      return res.status(appCheckResult.status).json({ success: false, message: appCheckResult.message });
    }
    // =========================================================

    // ✅ 2. التحقق من App Secret (طبقة الحماية الثانية من داخل التطبيق)
    const appSecret = req.headers['x-app-secret'];
    if (appSecret !== process.env.APP_SECRET) {
      return res.status(403).json({ success: false, message: 'غير مصرح لك باستخدام هذا الرابط (Invalid App Secret)' });
    }

    // 3. التأكد من وجود المستخدم (تم البحث عنه في الخطوة 0 أعلاه)
    if (!user) {
      return res.status(401).json({ success: false, message: 'بيانات الدخول غير صحيحة' });
    }

    if (user.is_blocked) {
      return res.status(403).json({ success: false, message: 'هذا الحساب محظور. تواصل مع الدعم.' });
    }

    // ✅ [FIX F-09] التحقق مما إذا كان الحساب في فترة الحظر المؤقت
    if (user.lockout_until && new Date(user.lockout_until) > new Date()) {
      const remainingMinutes = Math.ceil((new Date(user.lockout_until) - new Date()) / 60000);
      return res.status(429).json({ 
        success: false, 
        message: `تم حظر الدخول مؤقتاً لحماية الحساب. يرجى المحاولة بعد ${remainingMinutes} دقيقة.` 
      });
    }

    // 4. التحقق من كلمة المرور
    const isMatch = await bcrypt.compare(password, user.password);
    
    // ✅ [FIX F-09] معالجة حالة كلمة المرور الخاطئة وتطبيق التراجع الأسي
    if (!isMatch) {
      const newAttempts = (user.failed_attempts || 0) + 1;
      let lockoutUntil = null;

      // تطبيق الحظر المتزايد بعد 5 محاولات (5 دقائق، 10 دقائق، 20 دقيقة...)
      if (newAttempts >= 5) {
        const lockoutMinutes = Math.pow(2, newAttempts - 5) * 5; 
        lockoutUntil = new Date(Date.now() + lockoutMinutes * 60000).toISOString();
      }

      await supabase.from('users').update({
        failed_attempts: newAttempts,
        lockout_until: lockoutUntil
      }).eq('id', user.id);

      return res.status(401).json({ success: false, message: 'بيانات الدخول غير صحيحة' });
    }

    // ✅ [FIX F-09] تصفير عداد الأخطاء عند تسجيل الدخول الناجح
    if (user.failed_attempts > 0 || user.lockout_until) {
      await supabase.from('users').update({ 
        failed_attempts: 0, 
        lockout_until: null 
      }).eq('id', user.id);
    }

    // 5. إدارة بصمة الجهاز (Device Lock)
    // 🔒 قفل جهاز واحد للحساب كله (موبايل أو ويندوز، أيهما سبق). أول جهاز
    //    يسجل دخول (موبايل أو ويندوز) هو اللي بيتربط بالحساب؛ أي جهاز تاني
    //    مختلف - حتى لو منصة مختلفة - بيترفض.
    const { data: deviceData } = await supabase
      .from('devices')
      .select('fingerprint, windows_fingerprint')
      .eq('user_id', user.id)
      .maybeSingle();

    // 📱 تفاصيل الجهاز (الشركة المصنعة، الموديل، رقم البناء ...) بعد التنظيف
    //    null لو التطبيق قديم ولم يرسلها => لا نكتب فوق المحفوظ
    const cleanDeviceInfo = sanitizeDeviceInfo(deviceInfo, {
      fingerprint: deviceId,
      userAgent: req.headers['user-agent'],
    });

    const DEVICE_LOCK_MESSAGE = 'لا يمكن تسجيل الدخول من هذا الجهاز. الحساب مرتبط بجهاز آخر.';

    if (deviceData && deviceData.fingerprint) {
      // إذا كان جهاز موبايل مسجلاً مسبقاً، يجب أن يتطابق
      if (deviceData.fingerprint !== deviceId) {
        return res.status(403).json({ success: false, message: DEVICE_LOCK_MESSAGE });
      }
    } else if (deviceData && deviceData.windows_fingerprint) {
      // 🔒 الحساب مربوط بالفعل بجهاز ويندوز - نرفض تسجيل دخول الموبايل من جهاز مختلف
      return res.status(403).json({ success: false, message: DEVICE_LOCK_MESSAGE });
    } else if (deviceData) {
      // صف الأجهزة موجود لكن فاضي من الاتنين (مثلاً بعد تصفير إداري):
      // نسجل بصمة الموبايل لأول مرة.
      const { error: linkErr } = await supabase
        .from('devices')
        .update({ fingerprint: deviceId })
        .eq('user_id', user.id);
      if (linkErr) throw linkErr;
    } else {
      // تسجيل الجهاز لأول مرة (بدون device_info عمداً: لو العمود لسه مش متضاف
      // ما نكسرش قفل الجهاز - التفاصيل بتتحفظ في خطوة منفصلة تحت)
      await supabase.from('devices').insert({ 
        user_id: user.id, 
        fingerprint: deviceId 
      });
    }

    // 📱 حفظ/تحديث تفاصيل الجهاز (best-effort: أي فشل لا يمنع تسجيل الدخول)
    if (cleanDeviceInfo) {
      try {
        const { error: infoError } = await supabase
          .from('devices')
          .update({ device_info: cleanDeviceInfo })
          .eq('user_id', user.id);
        if (infoError) console.warn('⚠️ [Login] تعذر حفظ device_info:', infoError.message);
      } catch (infoErr) {
        console.warn('⚠️ [Login] تعذر حفظ device_info:', infoErr?.message || infoErr);
      }
    }

    // 6. ✅ جلب صورة المدرس ومعالجة الرابط
    let profileImage = null;
    if (user.role === 'teacher' && user.teacher_profile_id) {
        const { data: teacherData } = await supabase
            .from('teachers')
            .select('profile_image')
            .eq('id', user.teacher_profile_id)
            .single();
        
        if (teacherData && teacherData.profile_image) {
            profileImage = teacherData.profile_image;
            
            // ✅ استخدام BASE_URL بدلاً من الرابط الثابت
            if (!profileImage.startsWith('http')) {
                profileImage = `${BASE_URL}/api/public/get-avatar?file=${profileImage}`;
            }
        }
    }

    // 7. إنشاء التوكن (JWT)
    const token = jwt.sign(
        { 
            userId: user.id, 
            username: user.username, 
            deviceId: deviceId 
        },
        process.env.JWT_SECRET,
        { expiresIn: '365d' } // صلاحية سنة
    );

    // حفظ التوكن في قاعدة البيانات
    const { error: updateError } = await supabase
        .from('users')
        .update({ jwt_token: token })
        .eq('id', user.id);

    if (updateError) throw updateError;

    invalidateUserCaches(user.id); // 🗄️ توكن/جهاز جديد: أي جهاز قديم يخرج فوراً

    // ✅ طباعة بيانات تسجيل الدخول الناجح مع الـ Device ID
    console.log(`✅ [Login Success]: User ID: ${user.id} | Username: ${user.username} | Device ID: ${deviceId}`);

    // 8. الرد مع البيانات (شاملة رابط الصورة الكامل)
    return res.status(200).json({
      success: true,
      token,
      user: {
        id: user.id,
        firstName: user.first_name,
        username: user.username,
        isAdmin: user.is_admin,
        role: user.role,
        profileImage: profileImage // ✅ يصل للتطبيق كرابط كامل جاهز للعرض
      }
    });

  } catch (err) {
    console.error("Login Error:", err);
    return res.status(500).json({ success: false, message: 'خطأ في السيرفر' });
  }
};
