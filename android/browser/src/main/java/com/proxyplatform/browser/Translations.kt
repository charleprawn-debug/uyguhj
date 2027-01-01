package com.proxyplatform.browser

/** English and Hindi text for the portal, keyed by the Arabic source string. Generated once; edit freely. */
internal data class Translation(val en: String, val hi: String)

private fun translations0(): Map<String, Translation> = mapOf(
    "تعذّر قراءة الملفات المحفوظة أو فك تشفيرها. لم نحذفها أو نستبدلها؛ أعد المحاولة." to Translation(
        "Could not read or decrypt the saved profiles. Nothing was deleted or replaced; please try again.",
        "सहेजी गई प्रोफ़ाइलें पढ़ी या डिक्रिप्ट नहीं हो सकीं। कुछ भी हटाया या बदला नहीं गया; फिर कोशिश करें।",
    ),
    "تمت استعادة {0} ملفًا من حسابك. ستُحمَّل الكوكيز تلقائيًا عند فتح أي ملف." to Translation(
        "Restored {0} profiles from your account. Cookies load automatically when you open a profile.",
        "आपके खाते से {0} प्रोफ़ाइलें बहाल हुईं। प्रोफ़ाइल खोलने पर कुकीज़ अपने-आप लोड होंगी।",
    ),
    "تعذرت المزامنة السحابية الآن؛ تُعرض ملفاتك المحلية ويمكنك إعادة المحاولة." to Translation(
        "Cloud sync failed for now. Your local profiles are shown and you can retry.",
        "अभी क्लाउड सिंक नहीं हो सका। आपकी स्थानीय प्रोफ़ाइलें दिखाई जा रही हैं; दोबारा कोशिश कर सकते हैं।",
    ),
    "تعذر تحميل بروكسيات الحساب الآن؛ تستطيع إضافة بروكسي يدويًا." to Translation(
        "Could not load account proxies. You can add a proxy manually.",
        "खाते की प्रॉक्सी लोड नहीं हो सकीं। आप प्रॉक्सी खुद जोड़ सकते हैं।",
    ),
    "تعذر تحديث الباقات وحدّ الملفات المسموح به." to Translation(
        "Could not update packages and your profile limit.",
        "पैकेज और प्रोफ़ाइल सीमा अपडेट नहीं हो सकी।",
    ),
    "جارٍ مزامنة جميع الملفات والكوكيز والبصمات مع السحابة…" to Translation(
        "Syncing all profiles, cookies and fingerprints with the cloud…",
        "सभी प्रोफ़ाइलें, कुकीज़ और फ़िंगरप्रिंट क्लाउड से सिंक हो रहे हैं…",
    ),
    "اكتملت المزامنة مع {0} أخطاء (رفع {1}، تحميل {2})." to Translation(
        "Sync finished with {0} errors (uploaded {1}, downloaded {2}).",
        "सिंक {0} त्रुटियों के साथ पूरा हुआ (अपलोड {1}, डाउनलोड {2})।",
    ),
    "تمت المزامنة السحابية بنجاح (تم رفع {0} وتحميل {1})." to Translation(
        "Cloud sync complete (uploaded {0}, downloaded {1}).",
        "क्लाउड सिंक पूरा हुआ (अपलोड {0}, डाउनलोड {1})।",
    ),
    "جميع ملفاتك وكوكيزك وبصماتك محدّثة بالكامل على السحابة." to Translation(
        "All your profiles, cookies and fingerprints are up to date in the cloud.",
        "आपकी सभी प्रोफ़ाइलें, कुकीज़ और फ़िंगरप्रिंट क्लाउड पर अद्यतन हैं।",
    ),
    "تعذرت المزامنة السحابية. تحقق من الاتصال وحاول مجددًا." to Translation(
        "Cloud sync failed. Check your connection and try again.",
        "क्लाउड सिंक विफल रहा। कनेक्शन जाँचें और फिर कोशिश करें।",
    ),
    "توجد نسخة أحدث في السحابة من جهاز آخر، فلم نستبدلها. افتح الملف لتحميلها." to Translation(
        "Another device saved a newer copy, so it was not overwritten. Open the profile to download it.",
        "किसी दूसरे डिवाइस ने नया संस्करण सहेजा है, इसलिए उसे बदला नहीं गया। डाउनलोड करने के लिए प्रोफ़ाइल खोलें।",
    ),
    "جارٍ التحقق من أحدث نسخة سحابية لملف «{0}»…" to Translation(
        "Checking for the latest cloud copy of “{0}”…",
        "“{0}” का नवीनतम क्लाउड संस्करण जाँचा जा रहा है…",
    ),
    "تعذرت مزامنة هذا الملف." to Translation(
        "Could not sync this profile.",
        "यह प्रोफ़ाइल सिंक नहीं हो सकी।",
    ),
    "جارٍ استعادة الكوكيز والبيانات والبصمة لملف «{0}» من السحابة…" to Translation(
        "Restoring cookies, data and fingerprint for “{0}” from the cloud…",
        "“{0}” की कुकीज़, डेटा और फ़िंगरप्रिंट क्लाउड से बहाल हो रहे हैं…",
    ),
    "جارٍ فحص البروكسي ومطابقة المنطقة الزمنية واللغة لملف «{0}» تلقائيًا…" to Translation(
        "Checking the proxy and matching time zone and language for “{0}”…",
        "“{0}” के लिए प्रॉक्सी जाँचकर समय क्षेत्र और भाषा मिलाई जा रही है…",
    ),
    "خطأ في الاتصال" to Translation(
        "Connection error",
        "कनेक्शन त्रुटि",
    ),
    "تعذرت استعادة النسخة السحابية لملف {0}: {1}." to Translation(
        "Could not restore the cloud copy of {0}: {1}.",
        "{0} की क्लाउड कॉपी बहाल नहीं हो सकी: {1}।",
    ),
    "تحقق من البروكسي لمنع فتح الملف بتوقيت UTC" to Translation(
        "check the proxy, to avoid opening the profile in UTC",
        "प्रॉक्सी जाँचें, ताकि प्रोफ़ाइल UTC समय पर न खुले",
    ),
    "تعذّر فحص البروكسي قبل الفتح لملف {0}: {1}." to Translation(
        "Proxy check before opening {0} failed: {1}.",
        "{0} खोलने से पहले प्रॉक्सी जाँच विफल: {1}।",
    ),
    "تم حفظ ومزامنة كوكيز وبيانات «{0}» إلى السحابة تلقائيًا." to Translation(
        "Cookies and data of “{0}” were saved and synced to the cloud.",
        "“{0}” की कुकीज़ और डेटा क्लाउड पर सहेजकर सिंक कर दिए गए।",
    ),
    "تحقق من الإنترنت" to Translation(
        "check your internet connection",
        "इंटरनेट कनेक्शन जाँचें",
    ),
    "تم حفظ «{0}» محليًا؛ تعذر الرفع السحابي التلقائي ({1})." to Translation(
        "“{0}” was saved on this device; automatic cloud upload failed ({1}).",
        "“{0}” इस डिवाइस पर सहेजी गई; क्लाउड पर अपने-आप अपलोड विफल ({1})।",
    ),
    "أكمل الحقول المطلوبة أولًا." to Translation(
        "Fill in the required fields first.",
        "पहले ज़रूरी फ़ील्ड भरें।",
    ),
    "كلمة المرور يجب أن تكون 8 أحرف على الأقل." to Translation(
        "The password must be at least 8 characters.",
        "पासवर्ड कम से कम 8 अक्षरों का होना चाहिए।",
    ),
    "تعذر تسجيل الدخول. تحقق من اتصالك وحاول مجددًا." to Translation(
        "Could not sign in. Check your connection and try again.",
        "साइन इन नहीं हो सका। कनेक्शन जाँचें और फिर कोशिश करें।",
    ),
    "جارٍ تحديث بيانات باقتك. حاول مجددًا بعد لحظات." to Translation(
        "Updating your plan. Try again in a moment.",
        "आपका प्लान अपडेट हो रहा है। थोड़ी देर में फिर कोशिश करें।",
    ),
    "وصلت إلى حد {0} ملف في باقتك الحالية." to Translation(
        "You reached the limit of {0} profiles in your current plan.",
        "आप मौजूदा प्लान की {0} प्रोफ़ाइलों की सीमा तक पहुँच गए हैं।",
    ),
    "تعذّر فتح تخزين الملفات؛ عد إلى القائمة وأعد المحاولة." to Translation(
        "Could not open profile storage. Go back to the list and try again.",
        "प्रोफ़ाइल स्टोरेज नहीं खुल सका। सूची पर लौटकर फिर कोशिश करें।",
    ),
    "تم حفظ الملف وبصمته ومزامنتهما سحابيًا مع حسابك." to Translation(
        "The profile and its fingerprint were saved and synced to your account.",
        "प्रोफ़ाइल और उसका फ़िंगरप्रिंट आपके खाते में सहेजकर सिंक कर दिए गए।",
    ),
    "تم حفظ الملف محليًا؛ ستتم مزامنته تلقائيًا عند توفر الاتصال." to Translation(
        "Saved on this device. It will sync automatically when you are online.",
        "इस डिवाइस पर सहेजा गया। इंटरनेट मिलते ही अपने-आप सिंक होगा।",
    ),
    "تعذر حفظ الملف." to Translation(
        "Could not save the profile.",
        "प्रोफ़ाइल सहेजी नहीं जा सकी।",
    ),
    "استعادة سحابية" to Translation(
        "Cloud restore",
        "क्लाउड से बहाली",
    ),
    "تسجيل الخروج؟" to Translation(
        "Sign out?",
        "साइन आउट करें?",
    ),
    "ملفاتك وكوكيزك وبصماتك المتزامنة محفوظة في حسابك السحابي، ويمكنك استعادتها عند الدخول من أي هاتف." to Translation(
        "Your synced profiles, cookies and fingerprints are kept in your cloud account. You can restore them by signing in on any phone.",
        "आपकी सिंक की गई प्रोफ़ाइलें, कुकीज़ और फ़िंगरप्रिंट क्लाउड खाते में सुरक्षित हैं। किसी भी फ़ोन पर साइन इन करके बहाल कर सकते हैं।",
    ),
    "تسجيل الخروج" to Translation(
        "Sign out",
        "साइन आउट",
    ),
    "إلغاء" to Translation(
        "Cancel",
        "रद्द करें",
    ),
    "المجموعة: {0}" to Translation(
        "Group: {0}",
        "समूह: {0}",
    ),
    "مباشر بدون بروكسي" to Translation(
        "Direct, no proxy",
        "सीधा, बिना प्रॉक्सी",
    ),
    "الاتصال: {0}" to Translation(
        "Connection: {0}",
        "कनेक्शन: {0}",
    ),
    "لغة الويب: {0}" to Translation(
        "Web language: {0}",
        "वेब भाषा: {0}",
    ),
    "منطقة وقت صفحات الويب: {0}" to Translation(
        "Web page time zone: {0}",
        "वेब पेज समय क्षेत्र: {0}",
    ),
    "مخصص ({0}, {1})" to Translation(
        "Custom ({0}, {1})",
        "कस्टम ({0}, {1})",
    ),
    "غير محدد" to Translation(
        "Not set",
        "सेट नहीं",
    ),
    "الموقع مغلق" to Translation(
        "Location off",
        "स्थान बंद",
    ),
    "تلقائي حسب عنوان خروج البروكسي" to Translation(
        "Automatic, based on proxy exit IP",
        "प्रॉक्सी के एग्ज़िट पते के अनुसार स्वचालित",
    ),
    "الموقع: {0}" to Translation(
        "Location: {0}",
        "स्थान: {0}",
    ),
    "البصمة المقفلة سحابيًا" to Translation(
        "Cloud-locked fingerprint",
        "क्लाउड पर लॉक फ़िंगरप्रिंट",
    ),
    "الجهاز: {0}" to Translation(
        "Device: {0}",
        "डिवाइस: {0}",
    ),
    "الشاشة: {0}×{1} ({2}x) · {3}" to Translation(
        "Screen: {0}×{1} ({2}x) · {3}",
        "स्क्रीन: {0}×{1} ({2}x) · {3}",
    ),
    "شريحة موبايل (4G/5G)" to Translation(
        "Mobile data (4G/5G)",
        "मोबाइल डेटा (4G/5G)",
    ),
    "واي فاي (Wi-Fi)" to Translation(
        "Wi-Fi",
        "वाई-फ़ाई (Wi-Fi)",
    ),
    "تلقائي (حسب الهاتف)" to Translation(
        "Automatic (follows phone)",
        "स्वचालित (फ़ोन के अनुसार)",
    ),
    "نوع الشبكة: {0}" to Translation(
        "Network type: {0}",
        "नेटवर्क प्रकार: {0}",
    ),
    "بصمة البذرة: {0}…" to Translation(
        "Fingerprint seed: {0}…",
        "फ़िंगरप्रिंट सीड: {0}…",
    ),
    "حالة المزامنة السحابية" to Translation(
        "Cloud sync status",
        "क्लाउड सिंक स्थिति",
    ),
    "النسخة السحابية: v{0} · {1}" to Translation(
        "Cloud copy: v{0} · {1}",
        "क्लाउड कॉपी: v{0} · {1}",
    ),
    "الإعدادات والبصمة متزامنة؛ لم تُرفع كوكيز بعد." to Translation(
        "Settings and fingerprint are synced; no cookies uploaded yet.",
        "सेटिंग्स और फ़िंगरप्रिंट सिंक हैं; अभी कोई कुकी अपलोड नहीं हुई।",
    ),
    "آخر جهاز مزامن: {0}" to Translation(
        "Last synced device: {0}",
        "आख़िरी सिंक डिवाइस: {0}",
    ),
    "ملاحظات: {0}" to Translation(
        "Notes: {0}",
        "नोट्स: {0}",
    ),
    "كلمات مرور البروكسي وملفات الكوكيز تُشفَّر عند التخزين والمزامنة." to Translation(
        "Proxy passwords and cookie files are encrypted in storage and during sync.",
        "प्रॉक्सी पासवर्ड और कुकी फ़ाइलें स्टोरेज और सिंक के दौरान एन्क्रिप्ट रहती हैं।",
    ),
    "إغلاق" to Translation(
        "Close",
        "बंद करें",
    ),
    "حذف ملف التصفح؟" to Translation(
        "Delete browsing profile?",
        "ब्राउज़िंग प्रोफ़ाइल हटाएँ?",
    ),
    "سيُحذف الملف والكوكيز والبصمة من هذا الجهاز ومن السحابة نهائيًا. لا يمكن التراجع عن ذلك." to Translation(
        "The profile, cookies and fingerprint will be permanently deleted from this device and the cloud. This cannot be undone.",
        "प्रोफ़ाइल, कुकीज़ और फ़िंगरप्रिंट इस डिवाइस और क्लाउड से स्थायी रूप से हट जाएँगे। इसे वापस नहीं किया जा सकता।",
    ),
    "تم حذف الملف وبياناته من الجهاز والسحابة." to Translation(
        "The profile and its data were deleted from the device and the cloud.",
        "प्रोफ़ाइल और उसका डेटा डिवाइस और क्लाउड से हटा दिया गया।",
    ),
    "مُسحت بيانات التصفح لكن تعذّر حذف إعداد الملف؛ أعد محاولة حذفه." to Translation(
        "Browsing data was cleared but the profile settings could not be removed; delete it again.",
        "ब्राउज़िंग डेटा साफ़ हो गया पर प्रोफ़ाइल सेटिंग नहीं हट सकी; दोबारा हटाएँ।",
    ),
    "تعذّر تأكيد مسح بيانات الملف. أبقينا إعداداته كي تتمكن من إعادة المحاولة." to Translation(
        "Could not confirm the data was cleared. The settings were kept so you can retry.",
        "डेटा साफ़ होने की पुष्टि नहीं हो सकी। दोबारा कोशिश के लिए सेटिंग्स रखी गई हैं।",
    ),
    "جارٍ الحذف…" to Translation(
        "Deleting…",
        "हटाया जा रहा है…",
    ),
    "حذف" to Translation(
        "Delete",
        "हटाएँ",
    ),
    "متصفح ملفات معزولة ومزامنة سحابية كاملة" to Translation(
        "Isolated browsing profiles with full cloud sync",
        "अलग-अलग ब्राउज़िंग प्रोफ़ाइलें, पूरे क्लाउड सिंक के साथ",
    ),
    "إنشاء حساب" to Translation(
        "Create account",
        "खाता बनाएँ",
    ),
    "أهلًا بعودتك" to Translation(
        "Welcome back",
        "वापसी पर स्वागत है",
    ),
    "سجّل دخولك لاستعادة جميع ملفاتك وكوكيزك وبصماتك على أي هاتف." to Translation(
        "Sign in to restore all your profiles, cookies and fingerprints on any phone.",
        "किसी भी फ़ोन पर अपनी सभी प्रोफ़ाइलें, कुकीज़ और फ़िंगरप्रिंट बहाल करने के लिए साइन इन करें।",
    ),
    "تسجيل الدخول" to Translation(
        "Sign in",
        "साइन इन",
    ),
    "حساب جديد" to Translation(
        "New account",
        "नया खाता",
    ),
    "الاسم الكامل" to Translation(
        "Full name",
        "पूरा नाम",
    ),
    "البريد الإلكتروني" to Translation(
        "Email",
        "ईमेल",
    ),
    "كلمة المرور" to Translation(
        "Password",
        "पासवर्ड",
    ),
    "إخفاء" to Translation(
        "Hide",
        "छिपाएँ",
    ),
    "إظهار" to Translation(
        "Show",
        "दिखाएँ",
    ),
    "ثمانية أحرف على الأقل. سيتم إنشاء الحساب على الخادم نفسه." to Translation(
        "At least eight characters. The account is created on the same server.",
        "कम से कम आठ अक्षर। खाता उसी सर्वर पर बनेगा।",
    ),
    "إنشاء الحساب" to Translation(
        "Create account",
        "खाता बनाएँ",
    ),
    "حسابك يتصل بخدمات التطبيق عبر اتصال مشفّر." to Translation(
        "Your account connects to the app services over an encrypted connection.",
        "आपका खाता एन्क्रिप्टेड कनेक्शन से ऐप सेवाओं से जुड़ता है।",
    ),
    "مساحاتك السحابية" to Translation(
        "Your cloud spaces",
        "आपके क्लाउड स्पेस",
    ),
    "حسابي" to Translation(
        "My account",
        "मेरा खाता",
    ),
    "خروج" to Translation(
        "Exit",
        "बाहर",
    ),
    "مزامنة سحابية كاملة" to Translation(
        "Full cloud sync",
        "पूरा क्लाउड सिंक",
    ),
    "{0} · {1} / {2} ملف نشط · {3} بنسخة كوكيز وجلسات محفوظة" to Translation(
        "{0} · {1} / {2} active profiles · {3} with saved cookies and sessions",
        "{0} · {1} / {2} सक्रिय प्रोफ़ाइलें · {3} में सहेजी कुकीज़ और सत्र",
    ),
    "لا توجد باقة نشطة · اختر باقة لإنشاء ملفات · {0} ملفًا متزامنًا" to Translation(
        "No active plan · choose a plan to create profiles · {0} synced profiles",
        "कोई सक्रिय प्लान नहीं · प्रोफ़ाइल बनाने के लिए प्लान चुनें · {0} सिंक प्रोफ़ाइलें",
    ),
    "جارٍ التحميل…" to Translation(
        "Loading…",
        "लोड हो रहा है…",
    ),
    "عرض الباقات" to Translation(
        "View plans",
        "प्लान देखें",
    ),
    "زيادة الحد" to Translation(
        "Raise limit",
        "सीमा बढ़ाएँ",
    ),
    "ملف جديد" to Translation(
        "New profile",
        "नई प्रोफ़ाइल",
    ),
    "مزامنة…" to Translation(
        "Syncing…",
        "सिंक हो रहा है…",
    ),
    "مزامنة الكل" to Translation(
        "Sync all",
        "सभी सिंक करें",
    ),
    "ابحث بالاسم أو المجموعة أو البروكسي" to Translation(
        "Search by name, group or proxy",
        "नाम, समूह या प्रॉक्सी से खोजें",
    ),
    "الكل ({0})" to Translation(
        "All ({0})",
        "सभी ({0})",
    ),
    "جارٍ تحديث البروكسيات والملفات السحابية…" to Translation(
        "Updating proxies and cloud profiles…",
        "प्रॉक्सी और क्लाउड प्रोफ़ाइलें अपडेट हो रही हैं…",
    ),
    "تحديث" to Translation(
        "Refresh",
        "रीफ़्रेश",
    ),
    "مساحتك الأولى بانتظارك" to Translation(
        "Your first space is waiting",
        "आपका पहला स्पेस तैयार होने को है",
    ),
    "لا توجد نتائج مطابقة" to Translation(
        "No matching results",
        "कोई मिलता परिणाम नहीं",
    ),
    "أنشئ ملف تصفح مع بروكسي وبصمة مستقلة، وستُحفظ بياناته وكوكيزه في حسابك السحابي." to Translation(
        "Create a browsing profile with its own proxy and fingerprint; its data and cookies are saved to your cloud account.",
        "अलग प्रॉक्सी और फ़िंगरप्रिंट वाली प्रोफ़ाइल बनाएँ; उसका डेटा और कुकीज़ आपके क्लाउड खाते में सहेजे जाएँगे।",
    ),
    "جرّب اسم الملف أو المجموعة أو عنوان البروكسي." to Translation(
        "Try the profile name, group or proxy address.",
        "प्रोफ़ाइल का नाम, समूह या प्रॉक्सी पता आज़माएँ।",
    ),
)

private fun translations1(): Map<String, Translation> = mapOf(
    "مباشر · بدون بروكسي" to Translation(
        "Direct · no proxy",
        "सीधा · बिना प्रॉक्सी",
    ),
    "التفاصيل" to Translation(
        "Details",
        "विवरण",
    ),
    "استعادة وفتح" to Translation(
        "Restore & open",
        "बहाल करके खोलें",
    ),
    "ابدأ التصفح" to Translation(
        "Start browsing",
        "ब्राउज़िंग शुरू करें",
    ),
    "مزامنة الملف" to Translation(
        "Sync profile",
        "प्रोफ़ाइल सिंक करें",
    ),
    "تعديل" to Translation(
        "Edit",
        "बदलें",
    ),
    "سحابة v{0} · جاهز للاستعادة" to Translation(
        "Cloud v{0} · ready to restore",
        "क्लाउड v{0} · बहाली के लिए तैयार",
    ),
    "متزامن v{0} · {1}" to Translation(
        "Synced v{0} · {1}",
        "सिंक v{0} · {1}",
    ),
    "سحابي · بلا كوكيز بعد" to Translation(
        "Cloud · no cookies yet",
        "क्लाउड · अभी कुकीज़ नहीं",
    ),
    "حماية عالية بدون عزل" to Translation(
        "High protection without isolation",
        "बिना आइसोलेशन के उच्च सुरक्षा",
    ),
    "تجاهل التغييرات؟" to Translation(
        "Discard changes?",
        "बदलाव छोड़ें?",
    ),
    "لم تُحفظ تعديلات هذا الملف بعد. هل تريد الرجوع دون حفظها؟" to Translation(
        "Changes to this profile are not saved. Go back without saving?",
        "इस प्रोफ़ाइल के बदलाव सहेजे नहीं गए। बिना सहेजे लौटें?",
    ),
    "تجاهل والرجوع" to Translation(
        "Discard and go back",
        "छोड़कर लौटें",
    ),
    "متابعة التعديل" to Translation(
        "Keep editing",
        "बदलाव जारी रखें",
    ),
    "رجوع" to Translation(
        "Back",
        "वापस",
    ),
    "إنشاء ملف احترافي" to Translation(
        "Create a professional profile",
        "प्रोफ़ेशनल प्रोफ़ाइल बनाएँ",
    ),
    "تعديل الملف" to Translation(
        "Edit profile",
        "प्रोफ़ाइल बदलें",
    ),
    "اسم الملف" to Translation(
        "Profile name",
        "प्रोफ़ाइल का नाम",
    ),
    "مثال: حساب إعلانات 1، متجر أمريكا" to Translation(
        "e.g. Ads account 1, US store",
        "जैसे: विज्ञापन खाता 1, अमेरिका स्टोर",
    ),
    "المجموعة (اختياري)" to Translation(
        "Group (optional)",
        "समूह (वैकल्पिक)",
    ),
    "مثال: إعلانات، عمل، متجر، شخصي" to Translation(
        "e.g. Ads, Work, Store, Personal",
        "जैसे: विज्ञापन, काम, स्टोर, निजी",
    ),
    "عمل" to Translation(
        "Work",
        "काम",
    ),
    "إعلانات" to Translation(
        "Ads",
        "विज्ञापन",
    ),
    "متجر" to Translation(
        "Store",
        "स्टोर",
    ),
    "شخصي" to Translation(
        "Personal",
        "निजी",
    ),
    "ملاحظات (اختياري)" to Translation(
        "Notes (optional)",
        "नोट्स (वैकल्पिक)",
    ),
    "مثال: البريد المرتبط أو ملاحظات الحساب" to Translation(
        "e.g. linked email or account notes",
        "जैसे: जुड़ा ईमेल या खाते के नोट्स",
    ),
    "تظهر قيم هاتفك الحقيقية فقط (الجهاز والأنوية والأبعاد والكانفس وWebGL) دون أي تعديل. وتبقى كل الحماية والاتصال كما تختارها في هذا الملف: البروكسي والمنطقة واللغة والتوقيت وWebRTC ونوع الشبكة (واي فاي أو 4G/5G) والموقع ومنع التسريب." to Translation(
        "Shows your phone's real values only (device, cores, dimensions, canvas and WebGL) without changes. All protection and connection settings stay as you choose for this profile: proxy, region, language, time zone, WebRTC, network type (Wi-Fi or 4G/5G), location and leak prevention.",
        "आपके फ़ोन की असली जानकारी (डिवाइस, कोर, आकार, कैनवस और WebGL) बिना बदलाव के दिखती है। सुरक्षा और कनेक्शन वैसे ही रहते हैं जैसे आप इस प्रोफ़ाइल में चुनते हैं: प्रॉक्सी, क्षेत्र, भाषा, समय क्षेत्र, WebRTC, नेटवर्क प्रकार (वाई-फ़ाई या 4G/5G), स्थान और लीक रोकथाम।",
    ),
    "بصمة الجهاز والمتصفح" to Translation(
        "Device and browser fingerprint",
        "डिवाइस और ब्राउज़र फ़िंगरप्रिंट",
    ),
    "هاتفك الحقيقي" to Translation(
        "Your real phone",
        "आपका असली फ़ोन",
    ),
    "لن تُستبدل بصمة الجهاز أو المتصفح؛ تظهر معلومات الهاتف كما هي." to Translation(
        "The device and browser fingerprint is not replaced; your phone's information appears as is.",
        "डिवाइस और ब्राउज़र फ़िंगरप्रिंट नहीं बदला जाएगा; फ़ोन की जानकारी जैसी है वैसी दिखेगी।",
    ),
    "بذرة البصمة: {0}…" to Translation(
        "Fingerprint seed: {0}…",
        "फ़िंगरप्रिंट सीड: {0}…",
    ),
    "تلقائي" to Translation(
        "Automatic",
        "स्वचालित",
    ),
    "توليد بصمة جديدة ومستقلة" to Translation(
        "Generate a new independent fingerprint",
        "नया स्वतंत्र फ़िंगरप्रिंट बनाएँ",
    ),
    "البصمة مقفلة لهذا الملف وتُزامَن كما هي على كل هاتف لمنع كشف تغيير الجهاز." to Translation(
        "The fingerprint is locked to this profile and synced unchanged to every phone, so a device change is not revealed.",
        "फ़िंगरप्रिंट इस प्रोफ़ाइल पर लॉक है और हर फ़ोन पर वैसा ही सिंक होता है, ताकि डिवाइस बदलना पता न चले।",
    ),
    "نوع اتصال الشبكة (navigator.connection)" to Translation(
        "Network connection type (navigator.connection)",
        "नेटवर्क कनेक्शन प्रकार (navigator.connection)",
    ),
    "شريحة 4G/5G" to Translation(
        "4G/5G SIM",
        "4G/5G सिम",
    ),
    "اختر شريحة 4G/5G عند استخدام بروكسي موبايل لمطابقة navigator.connection.type مع شبكة البروكسي." to Translation(
        "Choose 4G/5G with a mobile proxy so navigator.connection.type matches the proxy network.",
        "मोबाइल प्रॉक्सी के साथ 4G/5G चुनें ताकि navigator.connection.type प्रॉक्सी नेटवर्क से मेल खाए।",
    ),
    "سياسة WebRTC" to Translation(
        "WebRTC policy",
        "WebRTC नीति",
    ),
    "عبر البروكسي (آمن)" to Translation(
        "Through proxy (safe)",
        "प्रॉक्सी से (सुरक्षित)",
    ),
    "تمرير طبيعي (UDP/VPN)" to Translation(
        "Normal pass-through (UDP/VPN)",
        "सामान्य पास-थ्रू (UDP/VPN)",
    ),
    "حظر WebRTC" to Translation(
        "Block WebRTC",
        "WebRTC ब्लॉक करें",
    ),
    "يُعطِّل WebRTC بالكامل من محرك Gecko لمنع أي تسريب محتمل." to Translation(
        "Disables WebRTC entirely in the Gecko engine to prevent any possible leak.",
        "किसी भी लीक को रोकने के लिए Gecko इंजन में WebRTC पूरी तरह बंद करता है।",
    ),
    "يمرر WebRTC بشكل طبيعي مع إخفاء الـ IP المحلي؛ مناسب عند استخدام VPN أو بروكسي يدعم UDP." to Translation(
        "Passes WebRTC normally while hiding the local IP; suitable with a VPN or a UDP-capable proxy.",
        "लोकल IP छिपाकर WebRTC सामान्य रूप से चलाता है; VPN या UDP वाली प्रॉक्सी के लिए उपयुक्त।",
    ),
    "يُبقي WebRTC مفعّلًا مع حصر مرشّحات ICE عبر البروكسي فقط وحجب الـ IP الحقيقي." to Translation(
        "Keeps WebRTC on, restricts ICE candidates to the proxy and hides your real IP.",
        "WebRTC चालू रखता है, ICE कैंडिडेट सिर्फ़ प्रॉक्सी तक सीमित करता है और असली IP छिपाता है।",
    ),
    "البروكسي" to Translation(
        "Proxy",
        "प्रॉक्सी",
    ),
    "استخدم بروكسي الخدمة، أدخل بروكسيًا خارجيًا، أو اختر اتصالًا مباشرًا." to Translation(
        "Use a service proxy, enter an external proxy, or connect directly.",
        "सेवा की प्रॉक्सी लें, बाहरी प्रॉक्सी डालें, या सीधा कनेक्शन चुनें।",
    ),
    "بدون بروكسي" to Translation(
        "No proxy",
        "बिना प्रॉक्सी",
    ),
    "إدخال يدوي" to Translation(
        "Enter manually",
        "खुद दर्ज करें",
    ),
    "جارٍ التحميل" to Translation(
        "Loading",
        "लोड हो रहा है",
    ),
    "بروكسيات حسابك" to Translation(
        "Your account proxies",
        "आपके खाते की प्रॉक्सी",
    ),
    "سيستخدم المتصفح الإنترنت مباشرةً من الهاتف. لن يمر الاتصال عبر خادم وسيط أو بروكسي، وقد يظهر عنوان اتصالك الحقيقي للمواقع." to Translation(
        "The browser will use the phone's internet directly, without an intermediate server or proxy, so websites may see your real IP address.",
        "ब्राउज़र सीधे फ़ोन का इंटरनेट इस्तेमाल करेगा, बिना किसी बीच के सर्वर या प्रॉक्सी के, इसलिए वेबसाइटें आपका असली IP देख सकती हैं।",
    ),
    "عنوان البروكسي" to Translation(
        "Proxy address",
        "प्रॉक्सी पता",
    ),
    "المنفذ" to Translation(
        "Port",
        "पोर्ट",
    ),
    "اترك بيانات الدخول فارغة إذا كان البروكسي لا يتطلب مصادقة." to Translation(
        "Leave the credentials empty if the proxy needs no authentication.",
        "अगर प्रॉक्सी को लॉगिन नहीं चाहिए तो ये फ़ील्ड खाली छोड़ें।",
    ),
    "اسم المستخدم (اختياري)" to Translation(
        "Username (optional)",
        "यूज़रनेम (वैकल्पिक)",
    ),
    "كلمة مرور البروكسي (اختياري)" to Translation(
        "Proxy password (optional)",
        "प्रॉक्सी पासवर्ड (वैकल्पिक)",
    ),
    "أدخل عنوان البروكسي ومنفذًا صالحًا أولًا." to Translation(
        "Enter the proxy address and a valid port first.",
        "पहले प्रॉक्सी पता और सही पोर्ट डालें।",
    ),
    "فحص" to Translation(
        "Check",
        "जाँच",
    ),
    "تغيّرت إعدادات الاتصال أثناء الفحص. افحص الإعدادات الحالية مجددًا." to Translation(
        "Connection settings changed during the check. Check the current settings again.",
        "जाँच के दौरान कनेक्शन सेटिंग बदल गई। मौजूदा सेटिंग फिर जाँचें।",
    ),
    "فشل اتصال البروكسي." to Translation(
        "Proxy connection failed.",
        "प्रॉक्सी कनेक्शन विफल रहा।",
    ),
    "فحص البروكسي ومطابقة إعداداته" to Translation(
        "Check proxy and match its settings",
        "प्रॉक्सी जाँचें और सेटिंग मिलाएँ",
    ),
    "يُرسل الفحص طلب HTTPS إلى ipwho.is عبر البروكسي فقط؛ ستشاهد الخدمة عنوان خروج البروكسي لتقدير البلد والوقت." to Translation(
        "The check sends an HTTPS request to ipwho.is through the proxy only; the service sees the proxy exit address to estimate country and time.",
        "जाँच सिर्फ़ प्रॉक्सी से ipwho.is को HTTPS अनुरोध भेजती है; देश और समय के अनुमान के लिए सेवा प्रॉक्सी का एग्ज़िट पता देखेगी।",
    ),
    "تم اكتشاف خروج البروكسي ({0})" to Translation(
        "Proxy exit detected ({0})",
        "प्रॉक्सी एग्ज़िट मिला ({0})",
    ),
    "تم اكتشاف خروج البروكسي" to Translation(
        "Proxy exit detected",
        "प्रॉक्सी एग्ज़िट मिला",
    ),
    "إحداثيات تقديرية من موقع IP: {0}, {1}" to Translation(
        "Estimated coordinates from IP location: {0}, {1}",
        "IP स्थान से अनुमानित निर्देशांक: {0}, {1}",
    ),
    "دعم UDP: متاح (SOCKS5 UDP ASSOCIATE) · مناسب لتمرير WebRTC" to Translation(
        "UDP: available (SOCKS5 UDP ASSOCIATE) · suitable for WebRTC",
        "UDP: उपलब्ध (SOCKS5 UDP ASSOCIATE) · WebRTC के लिए उपयुक्त",
    ),
    "دعم UDP: غير متاح (TCP فقط) · يُنصح بوضع «عبر البروكسي» أو «حظر WebRTC»" to Translation(
        "UDP: unavailable (TCP only) · use “Through proxy” or “Block WebRTC”",
        "UDP: उपलब्ध नहीं (सिर्फ़ TCP) · “प्रॉक्सी से” या “WebRTC ब्लॉक करें” चुनें",
    ),
    "اللغة" to Translation(
        "Language",
        "भाषा",
    ),
    "مطابقة البروكسي" to Translation(
        "Match proxy",
        "प्रॉक्सी के अनुसार",
    ),
    "مخصص" to Translation(
        "Custom",
        "कस्टम",
    ),
    "يستخدم المتصفح en-US بدلاً من قراءة لغات الهاتف." to Translation(
        "The browser uses en-US instead of reading the phone's languages.",
        "ब्राउज़र फ़ोन की भाषाएँ पढ़ने के बजाय en-US इस्तेमाल करता है।",
    ),
    "تُشتق اللغة من بلد خروج البروكسي، مع en-US كخيار ثابت إذا لم تتوفر بيانات البلد." to Translation(
        "The language comes from the proxy exit country, with en-US as a fixed fallback if country data is missing.",
        "भाषा प्रॉक्सी के देश से ली जाती है; देश की जानकारी न होने पर en-US इस्तेमाल होता है।",
    ),
    "رمز اللغة" to Translation(
        "Language code",
        "भाषा कोड",
    ),
    "ar-SA أو en-US" to Translation(
        "ar-SA or en-US",
        "ar-SA या en-US",
    ),
    "المنطقة الزمنية" to Translation(
        "Time zone",
        "समय क्षेत्र",
    ),
    "يُمرَّر توقيت IANA المكتشف عبر البروكسي إلى بيئة Gecko لكل ملف متصفح؛ إذا لم ينجح الفحص يستخدم UTC." to Translation(
        "The IANA time zone detected through the proxy is passed to Gecko for each profile; if the check fails, UTC is used.",
        "प्रॉक्सी से पता चला IANA समय क्षेत्र हर प्रोफ़ाइल के Gecko को दिया जाता है; जाँच विफल होने पर UTC।",
    ),
    "الموقع" to Translation(
        "Location",
        "स्थान",
    ),
    "موقع مخصص" to Translation(
        "Custom location",
        "कस्टम स्थान",
    ),
    "إيقاف" to Translation(
        "Off",
        "बंद",
    ),
    "تلقائي عبر IP" to Translation(
        "Automatic by IP",
        "IP से स्वचालित",
    ),
    "يُستخدم موقع IP التقريبي المكتشف عبر البروكسي. وهو لا يمثل GPS دقيقًا." to Translation(
        "Uses the approximate IP location detected through the proxy. It is not precise GPS.",
        "प्रॉक्सी से पता चला अनुमानित IP स्थान इस्तेमाल होता है। यह सटीक GPS नहीं है।",
    ),
    "أدخل إحداثيات يدوية للمواقع التي تطلب الموقع. لا يقرأ المتصفح GPS الحقيقي للهاتف." to Translation(
        "Enter coordinates for sites that ask for location. The browser never reads your phone's real GPS.",
        "स्थान माँगने वाली साइटों के लिए निर्देशांक डालें। ब्राउज़र आपके फ़ोन का असली GPS कभी नहीं पढ़ता।",
    ),
    "خط العرض" to Translation(
        "Latitude",
        "अक्षांश",
    ),
    "خط الطول" to Translation(
        "Longitude",
        "देशांतर",
    ),
    "تُشفَّر بيانات البروكسي والبصمة والكوكيز وتُزامَن مع حسابك لتبقى متاحة على أي هاتف تسجّل الدخول منه." to Translation(
        "Proxy details, fingerprint and cookies are encrypted and synced to your account, available on any phone you sign in on.",
        "प्रॉक्सी जानकारी, फ़िंगरप्रिंट और कुकीज़ एन्क्रिप्ट होकर आपके खाते से सिंक होते हैं और साइन इन करने पर हर फ़ोन पर मिलते हैं।",
    ),
    "اكتب اسمًا للملف." to Translation(
        "Enter a profile name.",
        "प्रोफ़ाइल का नाम लिखें।",
    ),
    "أدخل عنوان البروكسي أو اختر الاتصال المباشر." to Translation(
        "Enter the proxy address or choose a direct connection.",
        "प्रॉक्सी पता डालें या सीधा कनेक्शन चुनें।",
    ),
    "أدخل منفذًا صالحًا بين 1 و65535." to Translation(
        "Enter a valid port between 1 and 65535.",
        "1 से 65535 के बीच सही पोर्ट डालें।",
    ),
    "أدخل قائمة لغات صحيحة مثل en-CA,en-US." to Translation(
        "Enter a valid language list such as en-CA,en-US.",
        "सही भाषा सूची डालें, जैसे en-CA,en-US।",
    ),
    "أدخل خطي عرض وطول ضمن الحدود الصحيحة." to Translation(
        "Enter latitude and longitude within valid limits.",
        "सही सीमा में अक्षांश और देशांतर डालें।",
    ),
    "إنشاء الملف ومزامنته" to Translation(
        "Create and sync profile",
        "प्रोफ़ाइल बनाकर सिंक करें",
    ),
    "حفظ ومزامنة التغييرات" to Translation(
        "Save and sync changes",
        "बदलाव सहेजकर सिंक करें",
    ),
    "تعذر تحميل الباقات. تحقق من اتصالك وحاول مجددًا." to Translation(
        "Could not load plans. Check your connection and try again.",
        "प्लान लोड नहीं हो सके। कनेक्शन जाँचें और फिर कोशिश करें।",
    ),
    "الباقات" to Translation(
        "Plans",
        "प्लान",
    ),
    "رصيد المحفظة" to Translation(
        "Wallet balance",
        "वॉलेट बैलेंस",
    ),
    "الباقة الحالية" to Translation(
        "Current plan",
        "मौजूदा प्लान",
    ),
    "لا توجد باقة نشطة" to Translation(
        "No active plan",
        "कोई सक्रिय प्लान नहीं",
    ),
    "اختر باقتك" to Translation(
        "Choose your plan",
        "अपना प्लान चुनें",
    ),
    "{0} / {1} ملف" to Translation(
        "{0} / {1} profiles",
        "{0} / {1} प्रोफ़ाइलें",
    ),
)

private fun translations2(): Map<String, Translation> = mapOf(
    "اختر الباقة المناسبة لعدد ملفاتك ومدة الاستخدام. يتم الدفع مباشرةً من رصيد المحفظة." to Translation(
        "Choose a plan by number of profiles and duration. Payment comes directly from your wallet balance.",
        "प्रोफ़ाइलों की संख्या और अवधि के अनुसार प्लान चुनें। भुगतान सीधे वॉलेट बैलेंस से होता है।",
    ),
    "جارٍ تحميل الباقات…" to Translation(
        "Loading plans…",
        "प्लान लोड हो रहे हैं…",
    ),
    "لا توجد باقات متاحة حاليًا" to Translation(
        "No plans available right now",
        "अभी कोई प्लान उपलब्ध नहीं",
    ),
    "عد لاحقًا أو تواصل مع الدعم." to Translation(
        "Check back later or contact support.",
        "बाद में देखें या सहायता से संपर्क करें।",
    ),
    "تأكيد الاشتراك" to Translation(
        "Confirm subscription",
        "सदस्यता की पुष्टि",
    ),
    "{0} · حتى {1} ملف نشط" to Translation(
        "{0} · up to {1} active profiles",
        "{0} · {1} तक सक्रिय प्रोफ़ाइलें",
    ),
    "رصيدك الحالي: {0} USD" to Translation(
        "Your balance: {0} USD",
        "आपका बैलेंस: {0} USD",
    ),
    "سيُخصم السعر من رصيد المحفظة. عند اختيار باقة أخرى، تحل محل باقتك الحالية." to Translation(
        "The price is taken from your wallet. Choosing another plan replaces your current one.",
        "कीमत वॉलेट से कटेगी। दूसरा प्लान चुनने पर वह मौजूदा प्लान की जगह लेगा।",
    ),
    "تم تفعيل باقة {0} بنجاح." to Translation(
        "The {0} plan is now active.",
        "{0} प्लान सक्रिय हो गया।",
    ),
    "تعذر شراء الباقة. تحقق من رصيد المحفظة وحاول مجددًا." to Translation(
        "Could not buy the plan. Check your wallet balance and try again.",
        "प्लान नहीं खरीदा जा सका। वॉलेट बैलेंस जाँचें और फिर कोशिश करें।",
    ),
    "تأكيد والدفع" to Translation(
        "Confirm and pay",
        "पुष्टि करके भुगतान करें",
    ),
    "مميزة" to Translation(
        "Featured",
        "ख़ास",
    ),
    "{0} ملف نشط" to Translation(
        "{0} active profiles",
        "{0} सक्रिय प्रोफ़ाइलें",
    ),
    "هذه باقتك الحالية" to Translation(
        "This is your current plan",
        "यह आपका मौजूदा प्लान है",
    ),
    "اختيار الباقة" to Translation(
        "Choose plan",
        "प्लान चुनें",
    ),
    "تغيير الباقة" to Translation(
        "Change plan",
        "प्लान बदलें",
    ),
    "تجديد هذه الباقة" to Translation(
        "Renew this plan",
        "यह प्लान नवीनीकृत करें",
    ),
    "شهر واحد" to Translation(
        "1 month",
        "1 महीना",
    ),
    "شهران" to Translation(
        "2 months",
        "2 महीने",
    ),
    "3 أشهر" to Translation(
        "3 months",
        "3 महीने",
    ),
    "6 أشهر" to Translation(
        "6 months",
        "6 महीने",
    ),
    "سنة" to Translation(
        "1 year",
        "1 साल",
    ),
    "{0} يوم" to Translation(
        "{0} days",
        "{0} दिन",
    ),
    "بيانات الحساب" to Translation(
        "Account details",
        "खाते की जानकारी",
    ),
    "المحفظة" to Translation(
        "Wallet",
        "वॉलेट",
    ),
    "عرض الرصيد وشحنه عبر USDT BEP20" to Translation(
        "View balance and top up with USDT BEP20",
        "बैलेंस देखें और USDT BEP20 से रिचार्ज करें",
    ),
    "إدارة جلساتك وبيانات حسابك من مكان واحد." to Translation(
        "Manage your sessions and account details in one place.",
        "अपने सत्र और खाते की जानकारी एक जगह प्रबंधित करें।",
    ),
    "تعذر تحميل الرصيد." to Translation(
        "Could not load the balance.",
        "बैलेंस लोड नहीं हो सका।",
    ),
    "رصيدك" to Translation(
        "Your balance",
        "आपका बैलेंस",
    ),
    "شحن المحفظة" to Translation(
        "Top up wallet",
        "वॉलेट रिचार्ज करें",
    ),
    "أدخل مبلغ الشحن المطلوب بعملة USDT." to Translation(
        "Enter the amount to add in USDT.",
        "जोड़ने की राशि USDT में डालें।",
    ),
    "المبلغ (USDT)" to Translation(
        "Amount (USDT)",
        "राशि (USDT)",
    ),
    "أدخل مبلغًا صحيحًا أكبر من صفر." to Translation(
        "Enter a valid amount greater than zero.",
        "शून्य से बड़ी सही राशि डालें।",
    ),
    "تعذر إنشاء طلب الشحن." to Translation(
        "Could not create the top-up request.",
        "रिचार्ज अनुरोध नहीं बन सका।",
    ),
    "متابعة إلى الدفع" to Translation(
        "Continue to payment",
        "भुगतान पर आगे बढ़ें",
    ),
    "حوّل {0} USDT على شبكة BEP20 إلى العنوان التالي فقط:" to Translation(
        "Send {0} USDT on the BEP20 network to this address only:",
        "BEP20 नेटवर्क पर {0} USDT सिर्फ़ इस पते पर भेजें:",
    ),
    "العنوان غير مهيأ. تواصل مع الدعم." to Translation(
        "The address is not set up. Contact support.",
        "पता तैयार नहीं है। सहायता से संपर्क करें।",
    ),
    "نسخ" to Translation(
        "Copy",
        "कॉपी",
    ),
    "بعد إتمام التحويل، أدخل TXID للتحقق من وصول المبلغ إلى العنوان الصحيح." to Translation(
        "After the transfer, enter the TXID to verify the amount reached the correct address.",
        "ट्रांसफ़र के बाद TXID डालें ताकि सही पते पर राशि पहुँचने की जाँच हो।",
    ),
    "TXID / رقم المعاملة" to Translation(
        "TXID / transaction number",
        "TXID / लेन-देन संख्या",
    ),
    "أدخل TXID صالحًا." to Translation(
        "Enter a valid TXID.",
        "सही TXID डालें।",
    ),
    "تم إرسال الطلب للتحقق. سيظهر الرصيد بعد تأكيد المعاملة." to Translation(
        "Submitted for verification. The balance appears once the transaction is confirmed.",
        "जाँच के लिए भेज दिया गया। लेन-देन की पुष्टि के बाद बैलेंस दिखेगा।",
    ),
    "تعذر التحقق من المعاملة." to Translation(
        "Could not verify the transaction.",
        "लेन-देन की जाँच नहीं हो सकी।",
    ),
    "تأكيد الطلب والتحقق" to Translation(
        "Confirm and verify",
        "पुष्टि करें और जाँचें",
    ),
    "إلغاء الطلب" to Translation(
        "Cancel request",
        "अनुरोध रद्द करें",
    ),
    "يلزم تسجيل الدخول من جديد لتفعيل التشفير الطرف-لطرف للمزامنة." to Translation(
        "Sign in again to enable end-to-end encryption for sync.",
        "सिंक का एंड-टू-एंड एन्क्रिप्शन चालू करने के लिए फिर साइन इन करें।",
    ),
    "انتهت الجلسة. سجّل الدخول من جديد." to Translation(
        "Your session ended. Sign in again.",
        "आपका सत्र समाप्त हो गया। फिर साइन इन करें।",
    ),
    "البريد الإلكتروني أو كلمة المرور غير صحيحة." to Translation(
        "Email or password is incorrect.",
        "ईमेल या पासवर्ड गलत है।",
    ),
    "تعذّر حفظ جلسة الدخول بأمان على هذا الجهاز. تأكد من تحديث التطبيق والنظام ثم حاول مجددًا." to Translation(
        "Could not securely save your sign-in on this device. Update the app and system, then try again.",
        "इस डिवाइस पर साइन-इन सुरक्षित रूप से सहेजा नहीं जा सका। ऐप और सिस्टम अपडेट करके फिर कोशिश करें।",
    ),
    "تم إنشاء الحساب، لكن تعذّر حفظ جلسة الدخول بأمان على هذا الجهاز. الحساب موجود؛ اختر تسجيل الدخول بدل إنشاء حساب جديد." to Translation(
        "Your account was created, but sign-in could not be saved securely on this device. The account exists; choose Sign in instead of creating it again.",
        "आपका खाता बन गया, लेकिन इस डिवाइस पर साइन-इन सुरक्षित रूप से सहेजा नहीं जा सका। खाता मौजूद है; दोबारा बनाने के बजाय साइन इन चुनें।",
    ),
    "هذا الحساب موجود مسبقًا." to Translation(
        "This account already exists.",
        "यह खाता पहले से मौजूद है।",
    ),
    "تحقق من البريد الإلكتروني وكلمة المرور (8 أحرف على الأقل)." to Translation(
        "Check your email and password (at least 8 characters).",
        "अपना ईमेल और पासवर्ड जाँचें (कम से कम 8 अक्षर)।",
    ),
    "تعذر الاتصال بالخادم ({0}). حاول مجددًا." to Translation(
        "Could not reach the server ({0}). Try again.",
        "सर्वर से संपर्क नहीं हो सका ({0})। फिर कोशिश करें।",
    ),
    "سمّ ملف التصفح أولًا." to Translation(
        "Name the browsing profile first.",
        "पहले प्रोफ़ाइल का नाम रखें।",
    ),
    "أدخل عنوان البروكسي." to Translation(
        "Enter the proxy address.",
        "प्रॉक्सी पता डालें।",
    ),
    "رقم المنفذ يجب أن يكون بين 1 و65535." to Translation(
        "The port must be between 1 and 65535.",
        "पोर्ट 1 से 65535 के बीच होना चाहिए।",
    ),
    "اختر HTTP أو SOCKS5." to Translation(
        "Choose HTTP or SOCKS5.",
        "HTTP या SOCKS5 चुनें।",
    ),
    "تعذّر حفظ الملفات على الجهاز. تحقق من مساحة التخزين وحاول مجددًا." to Translation(
        "Could not save the profiles on this device. Check storage space and try again.",
        "डिवाइस पर प्रोफ़ाइलें सहेजी नहीं जा सकीं। स्टोरेज जाँचें और फिर कोशिश करें।",
    ),
    "بيانات البروكسي المحفوظة غير صالحة." to Translation(
        "The saved proxy data is invalid.",
        "सहेजा गया प्रॉक्सी डेटा अमान्य है।",
    ),
    "أدخل بروكسيًا صالحًا أولًا." to Translation(
        "Enter a valid proxy first.",
        "पहले सही प्रॉक्सी डालें।",
    ),
    "استخدم HTTP أو SOCKS5." to Translation(
        "Use HTTP or SOCKS5.",
        "HTTP या SOCKS5 इस्तेमाल करें।",
    ),
    "خدمة تحديد موقع البروكسي ردّت: {0}" to Translation(
        "The proxy location service replied: {0}",
        "प्रॉक्सी स्थान सेवा का जवाब: {0}",
    ),
    "تعذر تحديد موقع البروكسي." to Translation(
        "Could not locate the proxy.",
        "प्रॉक्सी का स्थान पता नहीं चला।",
    ),
    "لم تُرجع خدمة تحديد الموقع بيانات كافية لهذا البروكسي." to Translation(
        "The location service did not return enough data for this proxy.",
        "स्थान सेवा ने इस प्रॉक्सी के लिए पूरा डेटा नहीं दिया।",
    ),
    "تعذر اختبار البروكسي. تحقق من العنوان والمنفذ وبيانات الدخول." to Translation(
        "Could not test the proxy. Check the address, port and credentials.",
        "प्रॉक्सी जाँच नहीं हो सकी। पता, पोर्ट और लॉगिन जाँचें।",
    ),
    "البروكسي لا يقبل مصادقة SOCKS5 المطلوبة." to Translation(
        "The proxy does not accept the required SOCKS5 authentication.",
        "प्रॉक्सी ज़रूरी SOCKS5 प्रमाणीकरण स्वीकार नहीं करती।",
    ),
    "بيانات مصادقة SOCKS5 غير صالحة." to Translation(
        "Invalid SOCKS5 credentials.",
        "SOCKS5 लॉगिन जानकारी अमान्य है।",
    ),
    "رفض بروكسي SOCKS5 بيانات الدخول." to Translation(
        "The SOCKS5 proxy rejected the credentials.",
        "SOCKS5 प्रॉक्सी ने लॉगिन जानकारी अस्वीकार की।",
    ),
    "طريقة مصادقة SOCKS5 غير مدعومة." to Translation(
        "Unsupported SOCKS5 authentication method.",
        "असमर्थित SOCKS5 प्रमाणीकरण तरीका।",
    ),
    "فشل فتح مسار عبر بروكسي SOCKS5 (رمز {0})." to Translation(
        "Could not open a route through the SOCKS5 proxy (code {0}).",
        "SOCKS5 प्रॉक्सी से रास्ता नहीं खुल सका (कोड {0})।",
    ),
    "رد SOCKS5 غير صالح." to Translation(
        "Invalid SOCKS5 reply.",
        "अमान्य SOCKS5 जवाब।",
    ),
    "رفض بروكسي HTTP إنشاء نفق للموقع (تحقق من CONNECT والمصادقة)." to Translation(
        "The HTTP proxy refused to open a tunnel (check CONNECT and authentication).",
        "HTTP प्रॉक्सी ने टनल बनाने से मना किया (CONNECT और प्रमाणीकरण जाँचें)।",
    ),
    "رد البروكسي أكبر من المتوقع." to Translation(
        "The proxy reply is larger than expected.",
        "प्रॉक्सी का जवाब अपेक्षा से बड़ा है।",
    ),
    "انقطع الاتصال أثناء تفاوض البروكسي." to Translation(
        "The connection dropped while negotiating with the proxy.",
        "प्रॉक्सी से बातचीत के दौरान कनेक्शन टूट गया।",
    ),
    "ملف التصفح يحتوي على عدد ملفات أكبر من الحد المسموح للمزامنة." to Translation(
        "The browsing profile has more files than the sync limit allows.",
        "प्रोफ़ाइल में सिंक सीमा से ज़्यादा फ़ाइलें हैं।",
    ),
    "حجم بيانات الكوكيز والتخزين يتجاوز الحد المسموح (64 MB)." to Translation(
        "Cookie and storage data exceeds the limit (64 MB).",
        "कुकी और स्टोरेज डेटा सीमा (64 MB) से ज़्यादा है।",
    ),
    "حجم بيانات الملف يتجاوز الحد المسموح (64 MB)." to Translation(
        "Profile data exceeds the limit (64 MB).",
        "प्रोफ़ाइल डेटा सीमा (64 MB) से ज़्यादा है।",
    ),
    "حجم الأرشيف المضغوط يتجاوز الحد المسموح (15 MB)." to Translation(
        "The compressed archive exceeds the limit (15 MB).",
        "कंप्रेस्ड आर्काइव सीमा (15 MB) से बड़ा है।",
    ),
    "حجم الأرشيف السحابي غير صالح." to Translation(
        "Invalid cloud archive size.",
        "क्लाउड आर्काइव का आकार अमान्य है।",
    ),
    "فشل التحقق من سلامة النسخة السحابية (SHA-256)." to Translation(
        "Cloud copy integrity check failed (SHA-256).",
        "क्लाउड कॉपी की अखंडता जाँच विफल (SHA-256)।",
    ),
    "مسار الملف غير صالح." to Translation(
        "Invalid profile path.",
        "प्रोफ़ाइल पथ अमान्य है।",
    ),
    "تعذر تجهيز مجلد ملفات المتصفح." to Translation(
        "Could not prepare the browser files folder.",
        "ब्राउज़र फ़ाइल फ़ोल्डर तैयार नहीं हो सका।",
    ),
    "تعذر إنشاء مجلد الاستعادة المؤقت." to Translation(
        "Could not create the temporary restore folder.",
        "अस्थायी बहाली फ़ोल्डर नहीं बन सका।",
    ),
    "الأرشيف السحابي يحتوي على عدد ملفات غير مسموح." to Translation(
        "The cloud archive has too many files.",
        "क्लाउड आर्काइव में बहुत ज़्यादा फ़ाइलें हैं।",
    ),
    "تنسيق النسخة السحابية غير مدعوم." to Translation(
        "Unsupported cloud copy format.",
        "क्लाउड कॉपी का प्रारूप समर्थित नहीं।",
    ),
    "مسار غير آمن داخل الأرشيف السحابي." to Translation(
        "Unsafe path inside the cloud archive.",
        "क्लाउड आर्काइव में असुरक्षित पथ।",
    ),
    "ملف غير مسموح داخل الأرشيف السحابي: {0}" to Translation(
        "File not allowed inside the cloud archive: {0}",
        "क्लाउड आर्काइव में अनुमत न होने वाली फ़ाइल: {0}",
    ),
    "النسخة السحابية لا تطابق هذا الملف (Profile key mismatch)." to Translation(
        "The cloud copy does not match this profile (Profile key mismatch).",
        "क्लाउड कॉपी इस प्रोफ़ाइल से मेल नहीं खाती (Profile key mismatch)।",
    ),
    "تعذر إنشاء مجلد الملف المحلي." to Translation(
        "Could not create the local profile folder.",
        "स्थानीय प्रोफ़ाइल फ़ोल्डर नहीं बन सका।",
    ),
    "حجم النسخة السحابية يتجاوز الحد المسموح." to Translation(
        "The cloud copy exceeds the size limit.",
        "क्लाउड कॉपी आकार सीमा से बड़ी है।",
    ),
    "تمت استعادة الكوكيز والبيانات من السحابة." to Translation(
        "Cookies and data restored from the cloud.",
        "कुकीज़ और डेटा क्लाउड से बहाल हो गए।",
    ),
    "تم رفع الكوكيز والبصمة والبيانات إلى السحابة." to Translation(
        "Cookies, fingerprint and data uploaded to the cloud.",
        "कुकीज़, फ़िंगरप्रिंट और डेटा क्लाउड पर अपलोड हो गए।",
    ),
    "الملف متزامن مسبقًا مع السحابة." to Translation(
        "The profile is already synced with the cloud.",
        "प्रोफ़ाइल पहले से क्लाउड के साथ सिंक है।",
    ),
    "تعذّر فك تشفير بيانات المزامنة. قد تكون كلمة المرور مختلفة أو البيانات تالفة." to Translation(
        "Could not decrypt sync data. The password may differ or the data is damaged.",
        "सिंक डेटा डिक्रिप्ट नहीं हो सका। पासवर्ड अलग हो सकता है या डेटा ख़राब है।",
    ),
    "انتظر حتى ينتهي فتح الملف الحالي." to Translation(
        "Wait until the current profile finishes opening.",
        "मौजूदा प्रोफ़ाइल खुलने तक प्रतीक्षा करें।",
    ),
    "تعذّر إغلاق جلسة المتصفح السابقة بأمان. حاول فتح الملف مجددًا." to Translation(
        "Could not close the previous browser session safely. Try opening the profile again.",
        "पिछला ब्राउज़र सत्र सुरक्षित रूप से बंद नहीं हो सका। प्रोफ़ाइल फिर खोलें।",
    ),
    "يلزم تحديث المتصفح" to Translation(
        "Browser update required",
        "ब्राउज़र अपडेट आवश्यक है",
    ),
    "هذه النسخة من المتصفح لم تعد مدعومة. يُرجى تحميل وتثبيت أحدث نسخة للمتابعة." to Translation(
        "This browser version is no longer supported. Please download and install the latest version to continue.",
        "यह ब्राउज़र संस्करण अब समर्थित नहीं है। जारी रखने के लिए कृपया नवीनतम संस्करण डाउनलोड और इंस्टॉल करें।",
    ),
    "إصدارك الحالي: {0} (رقم {1})" to Translation(
        "Your current version: {0} (code {1})",
        "आपका वर्तमान संस्करण: {0} (कोड {1})",
    ),
    "الحد الأدنى المطلوب: رقم {0}" to Translation(
        "Minimum required: code {0}",
        "न्यूनतम आवश्यक: कोड {0}",
    ),
    "تحميل النسخة الحديثة" to Translation(
        "Download latest version",
        "नवीनतम संस्करण डाउनलोड करें",
    ),
    "تحديث التطبيق" to Translation(
        "Update app",
        "ऐप अपडेट करें",
    ),
    "التحقق مجددًا" to Translation(
        "Check again",
        "फिर से जाँचें",
    ),
    "تعذّر التحقق من سلامة بيئة التشغيل" to Translation(
        "Runtime integrity check failed",
        "रनटाइम सुरक्षा जाँच विफल रही",
    ),
    "لأسباب أمنية، لا يمكن تشغيل هذا التطبيق في بيئة معدّلة أو غير موثوقة." to Translation(
        "For security reasons, this app cannot run in a modified or untrusted environment.",
        "सुरक्षा कारणों से, यह ऐप संशोधित या अविश्वसनीय वातावरण में नहीं चल सकता।",
    ),
)

private fun translationsReferrals(): Map<String, Translation> = mapOf(
    "الإحالات" to Translation(
        "Referrals",
        "रेफ़रल",
    ),
    "كود الدعوة والأرباح وطلبات السحب" to Translation(
        "Invite code, earnings and withdrawals",
        "आमंत्रण कोड, कमाई और निकासी",
    ),
    "كود الدعوة (اختياري)" to Translation(
        "Invite code (optional)",
        "आमंत्रण कोड (वैकल्पिक)",
    ),
    "تعذر تحميل بيانات الإحالات." to Translation(
        "Could not load referral data.",
        "रेफ़रल डेटा लोड नहीं हो सका।",
    ),
    "رصيد الإحالة" to Translation(
        "Referral balance",
        "रेफ़रल शेष",
    ),
    "المسجلون بكودك: {0}" to Translation(
        "Signed up with your code: {0}",
        "आपके कोड से जुड़े लोग: {0}",
    ),
    "إجمالي الأرباح: {0} USD" to Translation(
        "Total earned: {0} USD",
        "कुल कमाई: {0} USD",
    ),
    "إجمالي المسحوب: {0} USD" to Translation(
        "Total withdrawn: {0} USD",
        "कुल निकासी: {0} USD",
    ),
    "كود الدعوة الخاص بك" to Translation(
        "Your invite code",
        "आपका आमंत्रण कोड",
    ),
    "تم نسخ الكود." to Translation(
        "Code copied.",
        "कोड कॉपी हो गया।",
    ),
    "تربح {0}% من كل شحن رصيد يقوم به من أنشأ حسابه بكودك." to Translation(
        "You earn {0}% of every wallet top-up made by people who signed up with your code.",
        "आपके कोड से साइन अप करने वालों के हर वॉलेट टॉप-अप का {0}% आपको मिलता है।",
    ),
    "سحب الأرباح" to Translation(
        "Withdraw earnings",
        "कमाई निकालें",
    ),
    "لا توجد طرق سحب متاحة حاليًا." to Translation(
        "No withdrawal methods are available right now.",
        "अभी निकासी का कोई तरीका उपलब्ध नहीं है।",
    ),
    "الحد الأدنى للسحب {0} USD." to Translation(
        "Minimum withdrawal is {0} USD.",
        "न्यूनतम निकासी {0} USD है।",
    ),
    "طلب سحب" to Translation(
        "Request withdrawal",
        "निकासी अनुरोध",
    ),
    "المبلغ (USD)" to Translation(
        "Amount (USD)",
        "राशि (USD)",
    ),
    "عنوان الاستلام" to Translation(
        "Receiving address",
        "प्राप्ति पता",
    ),
    "اختر طريقة السحب." to Translation(
        "Choose a withdrawal method.",
        "निकासी का तरीका चुनें।",
    ),
    "أدخل مبلغًا صالحًا." to Translation(
        "Enter a valid amount.",
        "सही राशि दर्ज करें।",
    ),
    "رصيد الإحالة لا يكفي." to Translation(
        "Not enough referral balance.",
        "रेफ़रल शेष पर्याप्त नहीं है।",
    ),
    "أدخل عنوان الاستلام." to Translation(
        "Enter the receiving address.",
        "प्राप्ति पता दर्ज करें।",
    ),
    "تأكيد طلب السحب" to Translation(
        "Confirm withdrawal",
        "निकासी की पुष्टि करें",
    ),
    "سجل طلبات السحب" to Translation(
        "Withdrawal history",
        "निकासी इतिहास",
    ),
    "لا توجد طلبات سحب بعد." to Translation(
        "No withdrawal requests yet.",
        "अभी कोई निकासी अनुरोध नहीं।",
    ),
    "تم التحويل" to Translation(
        "Sent",
        "भेज दिया गया",
    ),
    "مرفوض" to Translation(
        "Rejected",
        "अस्वीकृत",
    ),
    "قيد المراجعة" to Translation(
        "Under review",
        "समीक्षा में",
    ),
    "سبب الرفض: {0}" to Translation(
        "Rejection reason: {0}",
        "अस्वीकृति का कारण: {0}",
    ),
    "ملاحظة الإدارة: {0}" to Translation(
        "Admin note: {0}",
        "एडमिन टिप्पणी: {0}",
    ),
    "أُعيد المبلغ إلى رصيد الإحالة." to Translation(
        "The amount was returned to your referral balance.",
        "राशि आपके रेफ़रल शेष में लौटा दी गई।",
    ),
    "سجل الأرباح" to Translation(
        "Earnings history",
        "कमाई इतिहास",
    ),
    "لا توجد أرباح بعد. شارك كودك لتبدأ." to Translation(
        "No earnings yet. Share your code to start.",
        "अभी कोई कमाई नहीं। शुरू करने के लिए कोड साझा करें।",
    ),
    "من شحن {0} USD · {1}" to Translation(
        "From a {0} USD top-up · {1}",
        "{0} USD के टॉप-अप से · {1}",
    ),
    "سيُخصم {0} USD من رصيد الإحالة ويُرسل الطلب للإدارة." to Translation(
        "{0} USD will be deducted from your referral balance and sent to the admin.",
        "{0} USD आपके रेफ़रल शेष से काटकर एडमिन को भेजा जाएगा।",
    ),
    "تأكد من صحة العنوان." to Translation(
        "Check that the address is correct.",
        "जाँच लें कि पता सही है।",
    ),
    "تم إرسال طلب السحب." to Translation(
        "Withdrawal request sent.",
        "निकासी अनुरोध भेज दिया गया।",
    ),
    "تعذر إرسال طلب السحب." to Translation(
        "Could not send the withdrawal request.",
        "निकासी अनुरोध नहीं भेजा जा सका।",
    ),
    "تأكيد" to Translation(
        "Confirm",
        "पुष्टि करें",
    ),
    "إعادة المحاولة" to Translation(
        "Retry",
        "फिर कोशिश करें",
    ),
)

private fun translationsSharing(): Map<String, Translation> = mapOf(
    "الملف غير موجود في السحابة. زامن ملفاتك ثم أعد المحاولة." to Translation(
        "The profile is not in the cloud. Sync your profiles and try again.",
        "प्रोफ़ाइल क्लाउड में नहीं है। प्रोफ़ाइलें सिंक करके फिर कोशिश करें।",
    ),
    "تعذّر استلام {0} من الملفات المُشاركة معك الآن؛ ستُعاد المحاولة عند التحديث." to Translation(
        "Could not receive {0} shared profiles yet; it will retry on refresh.",
        "{0} साझा प्रोफ़ाइलें अभी प्राप्त नहीं हो सकीं; रीफ़्रेश पर फिर कोशिश होगी।",
    ),
    "وصلك {0} ملف مُشارك وأصبح ملكك بالكامل." to Translation(
        "You received {0} shared profiles; they are now fully yours.",
        "आपको {0} साझा प्रोफ़ाइलें मिलीं; अब वे पूरी तरह आपकी हैं।",
    ),
    "انتظر انتهاء المزامنة ثم أعد المحاولة." to Translation(
        "Wait for sync to finish, then try again.",
        "सिंक पूरा होने दें, फिर कोशिश करें।",
    ),
    "تم إرسال «{0}» إلى {1}." to Translation(
        "“{0}” was sent to {1}.",
        "“{0}” को {1} पर भेज दिया गया।",
    ),
    "تعذر إرسال الملف." to Translation(
        "Could not send the profile.",
        "प्रोफ़ाइल नहीं भेजी जा सकी।",
    ),
    "مشاركة الملف «{0}»" to Translation(
        "Share profile “{0}”",
        "प्रोफ़ाइल “{0}” साझा करें",
    ),
    "سينتقل الملف بكوكيزه وبصمته وبروكسيه إلى الحساب الآخر، ويُحذف من حسابك. لا يمكنك التراجع." to Translation(
        "The profile with its cookies, fingerprint and proxy moves to the other account and leaves yours. This cannot be undone.",
        "प्रोफ़ाइल अपनी कुकीज़, फ़िंगरप्रिंट और प्रॉक्सी सहित दूसरे खाते में चली जाएगी और आपके खाते से हट जाएगी। इसे वापस नहीं किया जा सकता।",
    ),
    "البريد الإلكتروني للمستلم" to Translation(
        "Recipient email",
        "प्राप्तकर्ता का ईमेल",
    ),
    "جارٍ الإرسال…" to Translation(
        "Sending…",
        "भेजा जा रहा है…",
    ),
    "إرسال" to Translation(
        "Send",
        "भेजें",
    ),
    "كود الإحالة (اختياري)" to Translation(
        "Referral code (optional)",
        "रेफ़रल कोड (वैकल्पिक)",
    ),
    "إذا دعاك صديق فأدخل كوده، وإلا اتركه فارغًا." to Translation(
        "If a friend invited you, enter their code; otherwise leave it empty.",
        "किसी मित्र ने बुलाया हो तो उनका कोड लिखें, वरना खाली छोड़ें।",
    ),
    "انتهت باقتك وملفاتك معلّقة" to Translation(
        "Your package ended and your profiles are suspended",
        "आपका पैकेज समाप्त हो गया है और प्रोफ़ाइलें निलंबित हैं",
    ),
    "اشحن رصيدك واشترك قبل {0} وإلا ستُحذف ملفاتك نهائيًا." to Translation(
        "Top up and subscribe before {0}, or your profiles will be permanently deleted.",
        "{0} से पहले टॉप-अप करके सदस्यता लें, वरना प्रोफ़ाइलें स्थायी रूप से हट जाएँगी।",
    ),
    "اشحن رصيدك واشترك خلال 30 يومًا وإلا ستُحذف ملفاتك نهائيًا." to Translation(
        "Top up and subscribe within 30 days, or your profiles will be permanently deleted.",
        "30 दिनों में टॉप-अप करके सदस्यता लें, वरना प्रोफ़ाइलें स्थायी रूप से हट जाएँगी।",
    ),
    "معلّق · اشترك للتفعيل" to Translation(
        "Suspended · subscribe to activate",
        "निलंबित · सक्रिय करने के लिए सदस्यता लें",
    ),
    "مشاركة الملف" to Translation(
        "Share profile",
        "प्रोफ़ाइल साझा करें",
    ),
)

private fun translationsFreeTrials(): Map<String, Translation> = mapOf(
    "تم تفعيل «{0}» مجانًا." to Translation(
        "“{0}” was activated for free.",
        "“{0}” मुफ़्त में सक्रिय हो गया।",
    ),
    "تعذر تفعيل العرض. حاول مجددًا." to Translation(
        "Could not activate the offer. Try again.",
        "ऑफ़र सक्रिय नहीं हो सका। फिर कोशिश करें।",
    ),
    "مجانًا" to Translation(
        "Free",
        "मुफ़्त",
    ),
    "{0} ساعة" to Translation(
        "{0} hours",
        "{0} घंटे",
    ),
    "مرة واحدة لكل هاتف. بعد انتهائها تتعلّق ملفاتك حتى تشترك." to Translation(
        "Once per phone. When it ends, your profiles are suspended until you subscribe.",
        "हर फ़ोन पर एक बार। समाप्त होने पर सदस्यता लेने तक प्रोफ़ाइलें निलंबित रहेंगी।",
    ),
    "تفعيل مجاني" to Translation(
        "Activate for free",
        "मुफ़्त सक्रिय करें",
    ),
)

private fun translationsSupport(): Map<String, Translation> = mapOf(
    "تعذر تحميل حسابات الدعم." to Translation(
        "Could not load the support accounts.",
        "सहायता खाते लोड नहीं हो सके।",
    ),
    "لا يوجد تطبيق يمكنه فتح هذا الرابط." to Translation(
        "No app can open this link.",
        "कोई ऐप यह लिंक नहीं खोल सकता।",
    ),
    "التواصل مع الدعم" to Translation(
        "Contact support",
        "सहायता से संपर्क करें",
    ),
    "اختر الطريقة المناسبة لك" to Translation(
        "Choose how to reach us",
        "संपर्क का तरीका चुनें",
    ),
    "واتساب" to Translation(
        "WhatsApp",
        "WhatsApp",
    ),
    "تلغرام" to Translation(
        "Telegram",
        "Telegram",
    ),
    "لم تتم إضافة حسابات الدعم بعد." to Translation(
        "Support accounts have not been added yet.",
        "सहायता खाते अभी नहीं जोड़े गए हैं।",
    ),
    "هل تحتاج مساعدة؟" to Translation(
        "Need help?",
        "मदद चाहिए?",
    ),
    "إذا أردت الشحن بأي طريقة أخرى، يمكنك التواصل مع الدعم." to Translation(
        "If you want to top up another way, contact support.",
        "किसी और तरीके से टॉप-अप करने के लिए सहायता से संपर्क करें।",
    ),
)

internal val TRANSLATIONS: Map<String, Translation> by lazy { translations0() + translations1() + translations2() + translationsReferrals() + translationsSharing() + translationsFreeTrials() + translationsSupport() }
