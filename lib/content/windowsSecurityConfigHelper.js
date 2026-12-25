// ============================================================
// 🛡️ windowsSecurityConfigHelper.js — التحكم عن بُعد في فحوصات أمان تطبيق Windows
// ============================================================
// - ملف نقي (بدون supabase) فيُستورد من صفحة الداشبورد ومن الـ APIs.
// - مصدر الحقيقة لقائمة الفحوصات (id / الوصف / الكود اللي بيظهر للمستخدم).
//   ⚠️ الـ id لازم يطابق نفس الـ id في التطبيق: lib/core/services/windows_security/security_config.dart
// - التخزين: صف واحد في app_settings: key = 'windows_security_config'
//   value = JSON { version, report_only, reports_enabled, checks: { <id>: { enabled, report } } }
//   غياب الصف = كل الفحوصات الافتراضية (الافتراضي: مفعّل + تقارير).
//   ملحوظة: مفيش SQL migration — الجدول app_settings موجود أصلًا.
//
// كل فحص له مفتاحين مستقلين:
//   enabled → true: الفحص شغّال ويحجب لو اكتشف.   false: ما بيحجبش.
//   report  → true: بيبعت تقرير للسيرفر عند الاكتشاف.
// والتركيبة:
//   enabled=✓ report=✓  حجب + تقارير           (الافتراضي)
//   enabled=✓ report=✗  حجب بدون تقارير
//   enabled=✗ report=✓  مراقبة فقط: الفحص بيشتغل ويبلّغ، لكن مفيش حجب
//   enabled=✗ report=✗  متوقف تمامًا (الفحص مش بيتنفّذ أصلًا)
// ============================================================

export const WINDOWS_SECURITY_SETTING_KEY = 'windows_security_config';

// ─── الرسالة العامة اللي بتظهر لما أي فحص "يحجب" (SecurityBlockOverlay) ───
// نفس شكل "خطأ في الاتصال" عمدًا: مفيش كلمة بتفضح السبب. الكود الصغير تحت هو
// اللي بيفرّق بين الفحوصات.
const OVERLAY = {
  kind: 'overlay',
  title: 'خطأ في الاتصال',
  message: 'حدثت مشكلة في الاتصال بالشبكة. يرجى التأكد من استقرار الإنترنت وإعادة المحاولة.',
  note: 'تظهر على الشاشة كلها فوق التطبيق، ومعاها زر «إعادة المحاولة». الكود صغير وباهت تحت الرسالة.',
};
const overlay = (code, when) => ({ ...OVERLAY, code, when });

export const SECURITY_GROUPS = [
  { id: 'periodic',  label: 'فحوصات دورية',        hint: 'بتشتغل أول ما التطبيق يفتح وبعدين كل 4–7 ثواني طول وقت التشغيل.' },
  { id: 'remote',    label: 'الحماية من التحكم عن بُعد', hint: 'Remote Desktop وأدوات التحكم عن بُعد. بتشتغل مع الفحوصات الدورية، والحجب بيبقى على التطبيق كله (مش الامتحان بس).' },
  { id: 'sensitive', label: 'فحوصات العمليات الحساسة', hint: 'بتشتغل لحظة طلب رابط الفيديو أو فتح PDF.' },
  { id: 'audio',     label: 'حماية صوت المحاضرة',   hint: 'بتشتغل وقت تشغيل أي فيديو.' },
  { id: 'other',     label: 'حمايات أخرى',          hint: 'التركيز، البروكسي المحلي، بصمة الجهاز.' },
];

// ─── قائمة الفحوصات القابلة للتحكم ───────────────────────────────────────
// defaults: { enabled, report }  |  can_report=false: الفحص مش بيبعت تقارير أصلًا (مفتاح التقارير معطّل).
// event: اسم التقرير في لوج السيرفر (البحث عن: security_event:<event>).
export const WINDOWS_SECURITY_CHECKS = [
  // ═══════════ فحوصات دورية ═══════════
  {
    id: 'vm_dart', group: 'periodic',
    simple: 'بيشوف لو التطبيق شغّال جوّه جهاز افتراضي (VirtualBox / VMware ...)، لأن ده أسهل طريقة لتسجيل الشاشة من برّه الجهاز.',
    title: 'كشف الجهاز الافتراضي (SMBIOS)',
    what: 'يقرأ بيانات الـ BIOS من الريجستري ويدوّر على أسماء مزوّدي الـ VM: VMware / VirtualBox / QEMU / Xen / Parallels / Hyper-V (كـ VM ضيف فقط، مش WSL2).',
    detects: 'تشغيل التطبيق داخل Virtual Machine (أسهل طريقة لتسجيل الشاشة من برّه الجهاز).',
    error: overlay('0xE1A3', 'بعد 3–15 ثانية من الاكتشاف (أو فورًا عند فيديو/PDF/امتحان)'),
    event: 'vm', can_report: true, defaults: { enabled: true, report: true },
    sticky: false,
  },
  {
    id: 'vm_native', group: 'periodic',
    simple: 'نفس الفكرة، لكن بيسأل المعالج وكارت الشاشة مباشرة، فيكشف الجهاز الافتراضي حتى لو بيانات الـ BIOS اتغيّرت.',
    title: 'كشف الجهاز الافتراضي (CPUID + كارت الشاشة)',
    what: 'يقرأ اسم الـ hypervisor من المعالج (CPUID) ويفحص اسم كارت الشاشة (VMware SVGA / VirtualBox Graphics / ...). مفيش حظر عام لـ "Microsoft Hv" عشان WSL2 وCore Isolation.',
    detects: 'نفس السابق، لكن بطريقة تانية لو حد غيّر بيانات الـ BIOS.',
    error: overlay('0xE1A4', 'بعد 3–15 ثانية من الاكتشاف (أو فورًا عند فيديو/PDF/امتحان)'),
    event: 'vm', can_report: true, defaults: { enabled: true, report: true },
    sticky: false,
  },
  {
    id: 'debugger', group: 'periodic',
    simple: 'بيشوف لو حد رابط برنامج فحص كود (Debugger) بالتطبيق وهو شغّال.',
    title: 'كشف الـ Debugger',
    what: '4 طرق مع بعض: قراءة PEB مباشرة، IsDebuggerPresent، CheckRemoteDebuggerPresent، NtQueryInformationProcess.',
    detects: 'ربط x64dbg / OllyDbg / Visual Studio أو أي debugger بالتطبيق.',
    error: overlay('0xE1A7', 'بعد 3–15 ثانية، ويفضل لحد إعادة تشغيل التطبيق (حجب لاصق)'),
    event: 'debugger', can_report: true, defaults: { enabled: true, report: true },
    sticky: true,
  },
  {
    id: 'frida', group: 'periodic',
    simple: 'بيشوف لو أداة Frida (بتعدّل التطبيق وهو شغّال من غير ما تلمس ملفاته) موجودة.',
    title: 'كشف Frida',
    what: 'يدوّر على موديولات frida-agent / frida-gadget / frida-helper جوّه العملية، ويجرّب منفذ 27042 (frida-server).',
    detects: 'أداة Frida اللي بتعدّل سلوك التطبيق وهو شغال من غير ما تلمس الملفات.',
    error: overlay('0xE1AC', 'بعد 3–15 ثانية، ويفضل لحد إعادة تشغيل التطبيق (حجب لاصق)'),
    event: 'instrumentation', can_report: true, defaults: { enabled: true, report: true },
    sticky: true,
  },
  {
    id: 'untrusted_module', group: 'periodic',
    simple: 'بيشوف لو فيه ملف DLL غريب اتحمّل جوّه التطبيق (حقن كود).',
    title: 'DLL غير موثوق جوّه التطبيق',
    what: 'يعدّ كل DLL محمّل جوّه العملية. الموثوق: اللي في مجلد التطبيق أو ويندوز، أو الموقّع رقميًا (Authenticode)، أو من قايمة استثناءات صغيرة (Steam / Discord ...).',
    detects: 'حقن DLL بأي أداة (مش Frida بس).',
    error: overlay('0xE1BC', 'بعد 3–15 ثانية، ويفضل لحد إعادة تشغيل التطبيق (حجب لاصق)'),
    event: 'untrusted_module', can_report: true, defaults: { enabled: true, report: true },
    warn: 'لو طالب شاف الكود ده على جهاز سليم، شوف اسم الـ DLL في التقرير (security_event:untrusted_module) وضيفه لقايمة الاستثناءات في التطبيق.',
    sticky: true,
  },
  {
    id: 'api_hook', group: 'periodic',
    simple: 'بيشوف لو حد عدّل دوال الأمان في الذاكرة عشان يخدع الفحوصات.',
    title: 'Hook على دوال الأمان',
    what: 'يقارن أول 16 بايت من 5 دوال حساسة في الذاكرة بنفس البايتات في ملف الـ DLL على القرص، ويتأكد إن الفرق مش رايح لمكان خارج موديولات النظام.',
    detects: 'حد عامل hook على SetWindowDisplayAffinity أو NtQueryInformationProcess عشان يخلّيهم "ينجحوا" شكليًا.',
    error: overlay('0xE1C6', 'بعد 3–15 ثانية، ويفضل لحد إعادة تشغيل التطبيق (حجب لاصق)'),
    event: 'api_hook', can_report: true, defaults: { enabled: true, report: true },
    warn: 'كتير من مضادات الفيروسات وبرامج الحماية (EDR) بتعمل hooks شرعية جوّه كل العمليات، فممكن يحجب طلاب أبرياء. لو ظهرت بلاغات، اقفله هنا فورًا، أو خليه «مراقبة فقط» (مفعّل ✗ + تقارير ✓) أسبوع الأول.',
    sticky: true,
  },
  {
    id: 'code_injection', group: 'periodic',
    simple: 'بيشوف لو ظهر كود جديد قابل للتنفيذ في ذاكرة التطبيق بعد ما فتح (حقن كود يدوي).',
    title: 'كود محقون في الذاكرة (RWX)',
    what: 'بيمسح مناطق الذاكرة الخاصة القابلة للتنفيذ والكتابة، ويقارن عددها بأول فحص عند فتح التطبيق. الحد: زيادة 8 مناطق أو أكتر.',
    detects: 'تحميل كود يدويًا (manual mapping) بيفلت من فحص الـ DLL.',
    error: overlay('0xE1CB', 'بعد 3–15 ثانية، ويفضل لحد إعادة تشغيل التطبيق (حجب لاصق)'),
    event: 'code_injection', can_report: true, defaults: { enabled: true, report: true },
    warn: 'تعريفات كروت الشاشة وlibmpv وWARP ممكن تحجز ذاكرة من النوع ده بشكل شرعي. راقب التقارير بعد التفعيل، ولو طلعت بلاغات على أجهزة سليمة اقفله.',
    sticky: true,
  },
  {
    id: 'check_failure', group: 'periodic',
    simple: 'بيشوف لو حد بيعطّل الفحوصات نفسها (نتايجها بقت مستحيلة، زي «مفيش ولا ملف محمّل»).',
    title: 'تعطيل الفحوصات نفسها',
    what: 'عملية حقيقية ليها دايمًا موديولات محمّلة. لو قايمة الموديولات رجعت فاضية 5 فحوصات ورا بعض، يبقى حد بيعطّل الفحص نفسه.',
    detects: 'محاولة تعطيل/خداع فحوصات الأمان من جوّه.',
    error: overlay('0xE1C1', 'بعد 3–15 ثانية، ويفضل لحد إعادة تشغيل التطبيق (حجب لاصق)'),
    event: 'check_failure', can_report: true, defaults: { enabled: true, report: true },
    sticky: true,
  },
  {
    id: 'capture_protection', group: 'periodic',
    simple: 'بيتأكد إن حماية «منع تسجيل الشاشة» لسه شغّالة على نافذة التطبيق، ولو اتشالت مرتين ورا بعض يحجب.',
    title: 'حماية منع تسجيل الشاشة',
    what: 'الحماية نفسها (SetWindowDisplayAffinity) بتتطبق على نافذة التطبيق عند الفتح دايمًا. الفحص ده بيتأكد كل 4–7 ثواني إنها لسه شغالة (بيدوّر على النافذة بالـ PID)، وبيعيد تطبيقها لو اتشالت. لو اتشالت أو النافذة اختفت مرتين ورا بعض → حجب.',
    detects: 'برنامج بيشيل علامة منع التسجيل من نافذة التطبيق عشان OBS / Game Bar يشوفوها.',
    error: overlay('0xE1B2', 'بعد 3–15 ثانية من تأكّد الفقد (مرتين ورا بعض)'),
    event: 'capture_protection_lost', can_report: true, defaults: { enabled: true, report: true },
    note: 'إيقافه هنا بيوقف الحجب/المراقبة فقط — حماية التسجيل نفسها بتفضل مطبّقة عند فتح التطبيق.',
    sticky: false,
  },
  {
    id: 'known_tool', group: 'periodic',
    simple: 'بيشوف لو برنامج تحليل أو اعتراض شبكة مفتوح على الجهاز (Fiddler / Wireshark / x64dbg ...). لازم يظهر 3 مرات في 5 دقايق عشان يحجب.',
    title: 'أدوات تحليل معروفة (إشارة ضعيفة)',
    what: 'يدوّر بالاسم على عمليات وعناوين نوافذ: x64dbg, OllyDbg, IDA, Cheat Engine, Fiddler, mitmproxy, Wireshark, dnSpy, Charles, HTTP Debugger وغيرها. الحجب بيحصل بس لو ظهرت 3 مرات خلال 5 دقايق.',
    detects: 'أدوات التحليل واعتراض الشبكة المفتوحة على الجهاز (مش بالضرورة محقونة في التطبيق).',
    error: overlay('0xE1B7', 'بعد 20–90 ثانية من تأكيد التكرار (أو فورًا لو طلب فيديو/PDF بعد التكرار)'),
    event: 'known_tool', can_report: true, defaults: { enabled: true, report: true },
    warn: 'إشارة ضعيفة: الاسم بس. أول ظهور بيتسجّل كتقرير (enforced=false) من غير حجب.',
    sticky: false,
  },

  // ═══════════ التحكم عن بُعد ═══════════
  {
    id: 'remote_session', group: 'remote',
    simple: 'بيشوف لو التطبيق شغّال جوّه جلسة Remote Desktop (RDP)، يعني حد بيتحكم في جهاز الطالب من جهاز تاني، ويحجب التطبيق كله.',
    title: 'جلسة Remote Desktop (RDP)',
    what: 'يسأل ويندوز لو الجلسة الحالية بعيدة (SM_REMOTESESSION) ويقرا بروتوكول الجلسة (RDP / Citrix). الإشارة قطعية ومالهاش false positive تقريبًا، وتكلفتها صفر. بيحجب التطبيق كله (مش الامتحان بس): تسجيل الدخول والفيديو والـ PDF والامتحان.',
    detects: 'تشغيل التطبيق عن طريق Remote Desktop أو Citrix أو جلسة Hyper-V المحسّنة (Enhanced Session).',
    error: overlay('0xE1D9', 'بعد 3–15 ثانية من الاكتشاف (أو فورًا عند تسجيل الدخول/فيديو/PDF/امتحان). بيتشال لوحده لما الجلسة تبقى محلية.'),
    event: 'remote_session', can_report: true, defaults: { enabled: true, report: true },
    note: 'مابيغطّيش AnyDesk / TeamViewer / Quick Assist: دول بيعكسوا الجلسة المحلية ومش بيظهروا كجلسة بعيدة. بيغطّيهم الفحص اللي تحت (الإدخال المحقون)، وحماية منع تسجيل الشاشة بتخلّي النافذة سودا ليهم.',
    warn: 'الطلاب اللي بيشغّلوا التطبيق من جهاز سحابي (Windows 365 / Azure Virtual Desktop) أو جلسة بعيدة شرعية هيتحجبوا. لو ظهرت بلاغات، اقفله من هنا.',
    sticky: false,
  },
  {
    id: 'remote_input', group: 'remote',
    simple: 'بيشوف لو الماوس بيتحرّك بإدخال «محقون» (من برنامج مش من ماوس حقيقي) وإحنا شغّالين، ودي بصمة AnyDesk / TeamViewer. بيحجب التطبيق كله لو استمر.',
    title: 'إدخال ماوس محقون (SendInput)',
    what: 'ويندوز بيعلّم ضغطات الماوس اللي جاية من برنامج (SendInput) بعلامة LLMHF_INJECTED. التطبيق بيعدّ الضغطات والعجلة المحقونة وهو النافذة الأمامية (اللمس والقلم مستثنيين). لو العدد وصل 6 في آخر 60 ثانية يتسجّل كإشارة ضعيفة، ولازم تتكرر 3 مرات خلال 5 دقايق عشان يحجب (بتأخير عشوائي 20–90 ثانية). مفيش تسجيل لمكان الماوس ولا الأزرار، العدّ بس.',
    detects: 'التحكم في الماوس عن بُعد بأدوات زي AnyDesk / TeamViewer / RustDesk / Chrome Remote Desktop، لأنها بتكشف التحكم نفسه مش اسم البرنامج.',
    error: overlay('0xE1DE', 'بعد 20–90 ثانية من تأكيد التكرار (أو فورًا لو طلب فيديو/PDF/امتحان بعد التكرار). بيتشال لوحده لما الإدخال المحقون يقف.'),
    event: 'remote_input', can_report: true, defaults: { enabled: false, report: true },
    warn: 'إشارة ضعيفة ومقفول للحجب افتراضيًا (مراقبة فقط): بعض تعريفات الماوس والـ touchpad وأدوات الوصول (accessibility) والماكرو بتحقن إدخال بشكل شرعي. سيبه «مراقبة فقط» أسبوع وشوف تقارير security_event:remote_input، ولو العدد قليل على أجهزة الطلاب العادية فعّله للحجب.',
    note: 'مابيكشفش جهاز تحكم عن بُعد بالهاردوير (KVM over IP / HDMI capture) ولا driver مخصص: ده مالوش حل برمجي. الهدف رفع التكلفة والجهد مش السد الكامل.',
    sticky: false,
  },

  // ═══════════ العمليات الحساسة ═══════════
  {
    id: 'known_tool_hc', group: 'sensitive',
    simple: 'بس لحظة طلب الفيديو: لو أداة خطيرة (x64dbg / Cheat Engine / mitmproxy) شغّالة يحجب على طول.',
    title: 'أداة عالية الثقة وقت طلب الفيديو',
    what: 'لحظة طلب رابط الفيديو بس: لو لقى x64dbg / x32dbg / OllyDbg / Cheat Engine / mitmproxy (بالاسم) شغّال، يحجب فورًا من غير ما يستنى تكرار.',
    detects: 'اللحظة اللي المهاجم فيها بيعترض رابط الفيديو أو بيحلل التطبيق.',
    error: overlay('0xE1B8', 'فورًا لحظة طلب الفيديو'),
    event: 'known_tool_hc', can_report: true, defaults: { enabled: true, report: true },
    sticky: false,
  },
  {
    id: 'integrity_recheck', group: 'sensitive',
    simple: 'قبل الفيديو أو الـ PDF بيتأكد إن ملفات التطبيق ما اتعدّلتش وإن مفيش DLL مزروع جنبه.',
    title: 'إعادة فحص سلامة الملفات',
    what: 'قبل طلب الفيديو وفتح الـ PDF بيعيد فحص ملفات التطبيق (الحجم/الوقت + hash للمتغيّر) ويدوّر على أي DLL مزروع جنب التطبيق. بيحجب بس لو نسخة الـ exe مبنية بـ INTEGRITY_ENFORCE=1.',
    detects: 'استبدال ملف أو زرع DLL بعد ما التطبيق يفتح.',
    error: overlay('0xE1D0', 'فورًا لحظة طلب الفيديو/PDF، ويفضل لحد إعادة تشغيل التطبيق'),
    event: 'integrity_recheck_failed', can_report: true, defaults: { enabled: true, report: true },
    sticky: true,
  },

  // ═══════════ الصوت ═══════════
  {
    id: 'virtual_audio', group: 'audio',
    simple: 'لو صوت الجهاز طالع على كارت صوت وهمي (VB-Cable ...) بيمنع التشغيل، لأن ده بيتستخدم لتسجيل صوت المحاضرة.',
    title: 'منع كروت الصوت الوهمية',
    what: 'قبل تشغيل أي فيديو (وكل 5 ثواني أثناءه) يقرأ اسم جهاز الصوت الافتراضي. لو فيه VB-Audio / VoiceMeeter / Virtual Audio Cable / Virtual Cable يمنع التشغيل.',
    detects: 'تحويل صوت المحاضرة لكارت وهمي عشان يتسجّل.',
    error: {
      kind: 'player',
      title: 'شاشة خطأ المشغّل (مع زر إعادة المحاولة)',
      message: 'جهاز الصوت الحالي كارت صوت وهمي. اختر السماعات أو سماعة الأذن من إعدادات الصوت ثم اضغط إعادة المحاولة.',
      en: 'The current audio device is a virtual sound card. Select your speakers or headphones in Sound settings, then press Retry.',
      when: 'فورًا عند تشغيل الفيديو، أو خلال 5 ثواني لو اتغيّر الجهاز أثناء التشغيل',
    },
    event: 'virtual_audio_device', can_report: true, defaults: { enabled: true, report: true },
    sticky: false,
  },
  {
    id: 'exclusive_audio', group: 'audio',
    simple: 'بيشغّل الصوت بوضع خاص بياخد كارت الصوت لوحده، فبرامج التسجيل العادية (OBS / Audacity) بتسجّل سكوت.',
    title: 'تشغيل الصوت بالوضع الحصري (WASAPI Exclusive)',
    what: 'التطبيق بياخد كارت الصوت لوحده، فتسجيل الـ loopback العادي (OBS / Audacity) بيطلع ساكت. لو الجهاز رفض الوضع ده، الفيديو بيكمّل بالوضع العادي (قابل للتسجيل) وبيتبعت تقرير — من غير حجب (الحجب في الخيار اللي تحت).',
    detects: 'تسجيل صوت الجهاز الداخلي.',
    error: { kind: 'none', message: 'مفيش خطأ بيظهر للمستخدم. لو الجهاز رفض الوضع الحصري بيشتغل الفيديو عادي.' },
    event: 'audio_exclusive_failed', can_report: true, defaults: { enabled: true, report: true },
    note: 'لو اتقفل، الصوت بيشتغل بالوضع العادي دايمًا (بدون محاولة)، ومفيش مراقبة. تقرير فشل الوضع الحصري بيتبعت من هنا (حتى لو خيار المنع اللي تحت مفعّل).',
    no_monitor: true,
    sticky: false,
  },
  {
    id: 'exclusive_audio_required', group: 'audio',
    simple: 'لو الجهاز رفض الوضع الخاص للصوت، بيمنع الفيديو بدل ما يشغّله بصوت ممكن يتسجّل.',
    title: 'منع التشغيل لو الجهاز رفض الوضع الحصري',
    what: 'لو الجهاز رفض الوضع الحصري، بدل ما الفيديو يشتغل بوضع قابل للتسجيل، التشغيل بيتمنع.',
    detects: 'طالب شال علامة «Allow applications to take exclusive control» من خصائص جهاز الصوت عشان يسجّل.',
    error: {
      kind: 'player',
      title: 'شاشة خطأ المشغّل (مع زر إعادة المحاولة)',
      message: 'تعذّر تشغيل الصوت. اقفل البرامج التي تستخدم الصوت، وفعّل "السماح للتطبيقات بالتحكم الحصري" في خصائص جهاز الصوت، ثم أعد المحاولة.',
      en: 'Audio could not start. Close other apps using sound, enable "Allow applications to take exclusive control" in the sound device properties, then retry.',
      when: 'فورًا عند فتح الفيديو لو الجهاز رفض الوضع الحصري',
    },
    event: null, can_report: false, defaults: { enabled: false, report: false },
    note: 'تقرير الفشل بيتبعت من «تشغيل الصوت بالوضع الحصري» (فوق) بعلامة enforced=true لو المنع مفعّل.',
    warn: 'الاستثناء الوحيد من «كله مفعّل»: مقفول افتراضيًا. تفعيله بيمنع كل جهاز بيرفض الوضع الحصري (سماعات بلوتوث، درايفرات معينة، أجهزة عليها سياسات). راقب تقارير audio_exclusive_failed الأول وشوف نسبتهم قبل ما تفعّله.',
    sticky: false,
  },

  // ═══════════ حمايات أخرى ═══════════
  {
    id: 'focus_guard', group: 'other',
    simple: 'لو الطالب خرج من التطبيق لبرنامج تاني أكتر من 3 ثواني، التطبيق بيقفل نفسه.',
    title: 'قفل التطبيق عند فقد التركيز',
    what: 'لو نافذة التطبيق فقدت التركيز (Alt+Tab / فتح برنامج تاني) 3 ثواني، يظهر تحذير، وبعدها التطبيق يقفل نفسه بالكامل.',
    detects: 'الطالب اللي بيفتح برنامج تسجيل أو أداة تانية جنب التطبيق (ردع مش منع).',
    error: {
      kind: 'focus',
      title: 'تحذير فوق التطبيق',
      message: 'التطبيق فقد التركيز — هيتقفل تلقائيًا لو مرجعتش له',
      when: 'يظهر فورًا عند فقد التركيز، وبعد 3 ثواني التطبيق يقفل بدون أي رسالة تانية',
    },
    event: null, can_report: false, defaults: { enabled: true, report: false },
    warn: 'بيقفل التطبيق فجأة (exit). إشعار ويندوز أو نافذة نظام ممكن تفقده التركيز لحظة — لو في شكاوى، اقفله من هنا.',
    sticky: false,
  },
  {
    id: 'proxy_pid', group: 'other',
    simple: 'بيمنع أي برنامج غير التطبيق نفسه من سحب الفيديو من البروكسي المحلي.',
    title: 'البروكسي المحلي يرفض أي عملية غريبة',
    what: 'الفيديو بيعدّي على بروكسي محلي (127.0.0.1) جوّه التطبيق. لكل اتصال بيتأكد من جدول TCP في ويندوز إن صاحبه هو عمليتنا. غير كده يرد 403.',
    detects: 'برنامج تاني بيسحب الفيديو من البروكسي مباشرة بعد ما يعرف المنفذ والـ token.',
    error: {
      kind: 'player',
      title: 'شاشة خطأ المشغّل (مع زر إعادة المحاولة)',
      message: 'حدثت مشكلة في الاتصال بالشبكة. يرجى التأكد من استقرار الإنترنت وإعادة المحاولة.  (أو: فشل في تحميل الفيديو.)',
      when: 'الرفض (403) بيحصل بس للبرنامج الغريب. الطالب العادي مش بيشوف أي حاجة، إلا لو التحقق من الـ PID غلّط عنده — وقتها بيشوف رسالة الخطأ دي بدل الفيديو.',
    },
    event: 'proxy_foreign_caller', can_report: true, defaults: { enabled: true, report: true },
    sticky: false,
  },
  {
    id: 'proxy_tls', group: 'other',
    simple: 'بيشفّر الفيديو وهو بيتنقل جوّه الجهاز نفسه، عشان أدوات التقاط الشبكة ما تقراهوش.',
    title: 'تشفير الوصلة المحلية للفيديو (TLS)',
    what: 'يشفّر الاتصال المحلي بين المشغّل والبروكسي، فالتقاط حزم loopback (Wireshark / Npcap) يشوف بيانات مشفّرة. لو فشل بيرجع تلقائيًا لـ HTTP.',
    detects: 'التقاط الفيديو من الشبكة المحلية بأدوات sniffing.',
    error: { kind: 'none', message: 'مفيش خطأ بيظهر للمستخدم (لو فشل التشفير بيرجع HTTP تلقائيًا).' },
    event: null, can_report: false, defaults: { enabled: true, report: false },
    note: 'ده حماية مش فحص. اقفله لو الفيديو وقف بعد التفعيل على جهاز معيّن.',
    sticky: false,
  },
  {
    id: 'device_fingerprint', group: 'other',
    simple: 'بيبعت بصمة مشفّرة للجهاز مع تسجيل الدخول، عشان تقارن الأجهزة لو حساب اتشارك.',
    title: 'إرسال بصمة الجهاز مع تسجيل الدخول',
    what: 'يبعت hashes (من غير قيم خام) لـ MachineGuid + SMBIOS UUID + رقم القرص ضمن deviceInfo عند تسجيل الدخول. معرّف الجهاز الأساسي مش بيتأثر.',
    detects: 'مشاركة الحساب بين أجهزة (بيانات إضافية للمقارنة).',
    error: { kind: 'none', message: 'مفيش خطأ بيظهر للمستخدم.' },
    event: null, can_report: false, defaults: { enabled: true, report: false },
    sticky: false,
  },
];

// ─── فحوصات بتشتغل قبل ما التطبيق يتصل بالسيرفر: عرض فقط (مينفعش تتحكم فيها من هنا) ───
export const WINDOWS_SECURITY_FIXED = [
  {
    id: 'startup_integrity',
    simple: 'أول ما التطبيق يفتح بيتأكد إن ملفاته مش معدّلة، ولو معدّلة بيقفل.',
    title: 'سلامة الملفات عند فتح التطبيق',
    what: 'توقيع ECDSA لقائمة hashes كل ملفات التطبيق، بيتحقق منها الـ exe قبل ما يشتغل أي كود Dart.',
    error: {
      kind: 'messagebox',
      message: 'تعذّر تشغيل التطبيق. أعد تحميله من المصدر الرسمي.\nUnable to start the app. Please re-download it from the official source.\n(0xE2A1)',
      code: '0xE2A1',
      when: 'نافذة رسالة ويندوز، والتطبيق يقفل فورًا',
    },
    control: 'يتحكم فيه GitHub Variable اسمه INTEGRITY_ENFORCE (1 = قفل، 0 = تقارير فقط) وقت البناء.',
  },
  {
    id: 'startup_windows_build',
    simple: 'بيرفض يشتغل على إصدار ويندوز أقدم من 2004، لأن حماية منع التسجيل محتاجاه.',
    title: 'الحد الأدنى لإصدار ويندوز',
    what: 'Windows 10 build 19041 (إصدار 2004) أو أحدث، لأن حماية منع التسجيل محتاجاه.',
    error: {
      kind: 'screen',
      message: 'هذا التطبيق يحتاج Windows 10 (إصدار 2004) أو أحدث، أو Windows 11. من فضلك حدّث نظام التشغيل عبر Windows Update ثم أعد فتح التطبيق.',
      when: 'شاشة بديلة بدل التطبيق',
    },
    control: 'ثابت في الكود (متطلب توافق).',
  },
  {
    id: 'startup_hardening',
    simple: 'بيقفل أبواب معروفة لحقن الـ DLL قبل ما التطبيق يبدأ.',
    title: 'تحصين العملية (Process Hardening)',
    what: 'منع تحميل DLL من مسارات شبكة، تعطيل Extension Points (AppInit_DLLs)، تقييد مسارات تحميل الـ DLL، وتقييد صلاحيات فتح العملية.',
    error: { kind: 'none', message: 'مفيش خطأ بيظهر للمستخدم. لو إعداد فشل بيتسجّل hardening_failed بس.' },
    control: 'GitHub Variables وقت البناء: HARDEN_DLL_DIRS / HARDEN_IMAGE_LOAD / HARDEN_EXTENSION_POINTS / HARDEN_PROCESS_DACL.',
  },
];

// ─── الافتراضي ───────────────────────────────────────────────────────────
export function defaultChecksConfig() {
  const checks = {};
  for (const c of WINDOWS_SECURITY_CHECKS) {
    checks[c.id] = { enabled: c.defaults.enabled, report: c.defaults.report };
  }
  return checks;
}

export const DEFAULT_WINDOWS_SECURITY_CONFIG = {
  report_only: false,
  reports_enabled: true,
  checks: defaultChecksConfig(),
};

function toBool(v, fallback) {
  if (v === true || v === 1 || v === '1' || v === 'true') return true;
  if (v === false || v === 0 || v === '0' || v === 'false') return false;
  return fallback;
}

/**
 * يتحقق من القيم المرسلة ويرجّع { config } كاملة (المفقود/الغلط = الافتراضي)
 * أو { error } لو الشكل العام غلط. المفاتيح الغريبة بتتجاهل.
 */
export function sanitizeSecurityConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'صيغة إعدادات الأمان غير صحيحة' };
  }
  const rawChecks = input.checks && typeof input.checks === 'object' && !Array.isArray(input.checks) ? input.checks : {};
  const checks = {};
  for (const c of WINDOWS_SECURITY_CHECKS) {
    const raw = rawChecks[c.id] && typeof rawChecks[c.id] === 'object' ? rawChecks[c.id] : {};
    checks[c.id] = {
      enabled: toBool(raw.enabled, c.defaults.enabled),
      // الفحص اللي مبيبعتش تقارير أصلًا: المفتاح ثابت على الافتراضي.
      report: c.can_report ? toBool(raw.report, c.defaults.report) : c.defaults.report,
    };
  }
  return {
    config: {
      report_only: toBool(input.report_only, DEFAULT_WINDOWS_SECURITY_CONFIG.report_only),
      reports_enabled: toBool(input.reports_enabled, DEFAULT_WINDOWS_SECURITY_CONFIG.reports_enabled),
      checks,
    },
  };
}

/** يقرأ القيمة المخزنة (نص JSON) ويرجّع { version, config } أو null لو غير موجودة/تالفة. */
export function parseStoredSecurityConfig(raw) {
  if (!raw) return null;
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const { config, error } = sanitizeSecurityConfig(obj);
    if (error) return null;
    return { version: Number(obj.version) || 0, config };
  } catch (e) {
    return null;
  }
}

/** الرد اللي بيروح للتطبيق: أرقام وبوليانات فقط (من غير أي نصوص شرح). */
export function buildAppPayload(stored) {
  const parsed = stored ? parseStoredSecurityConfig(stored) : null;
  const config = parsed ? parsed.config : DEFAULT_WINDOWS_SECURITY_CONFIG;
  return {
    success: true,
    version: parsed ? parsed.version : 0,
    report_only: config.report_only,
    reports_enabled: config.reports_enabled,
    checks: config.checks,
  };
}
