'use strict';
/*
 * Portal interface language (Arabic is the source text; English and Hindi as on
 * Android). Translates rendered text so the views keep a single Arabic source.
 * Elements marked data-no-i18n hold user content and are never touched.
 */
(function () {
const DICTIONARY = {
  "تسجيل الخروج؟": ["Sign out?","साइन आउट करें?"],
  "تسجيل الخروج": ["Sign out","साइन आउट"],
  "إلغاء": ["Cancel","रद्द करें"],
  "مباشر بدون بروكسي": ["Direct, no proxy","सीधा, बिना प्रॉक्सी"],
  "الموقع مغلق": ["Location off","स्थान बंद"],
  "واي فاي (Wi-Fi)": ["Wi-Fi","वाई-फ़ाई (Wi-Fi)"],
  "إغلاق": ["Close","बंद करें"],
  "حذف": ["Delete","हटाएँ"],
  "تسجيل الدخول": ["Sign in","साइन इन"],
  "حساب جديد": ["New account","नया खाता"],
  "الاسم الكامل": ["Full name","पूरा नाम"],
  "البريد الإلكتروني": ["Email","ईमेल"],
  "كلمة المرور": ["Password","पासवर्ड"],
  "إخفاء": ["Hide","छिपाएँ"],
  "إظهار": ["Show","दिखाएँ"],
  "إنشاء الحساب": ["Create account","खाता बनाएँ"],
  "خروج": ["Sign out","साइन आउट"],
  "مزامنة سحابية كاملة": ["Full cloud sync","पूरा क्लाउड सिंक"],
  "جارٍ التحميل…": ["Loading…","लोड हो रहा है…"],
  "مزامنة الكل": ["Sync all","सब सिंक करें"],
  "تحديث": ["Refresh","रीफ़्रेश"],
  "لا توجد نتائج مطابقة": ["No matching results","कोई मेल नहीं मिला"],
  "التفاصيل": ["Details","विवरण"],
  "تعديل": ["Edit","बदलें"],
  "حماية عالية بدون عزل": ["High protection without isolation","अलगाव के बिना उच्च सुरक्षा"],
  "رجوع": ["Back","वापस"],
  "إنشاء ملف احترافي": ["Create profile","प्रोफ़ाइल बनाएँ"],
  "المجموعة (اختياري)": ["Group (optional)","समूह (वैकल्पिक)"],
  "ملاحظات (اختياري)": ["Notes (optional)","टिप्पणी (वैकल्पिक)"],
  "تلقائي": ["Automatic","स्वचालित"],
  "نوع اتصال الشبكة (navigator.connection)": ["Network connection type (navigator.connection)","नेटवर्क कनेक्शन प्रकार (navigator.connection)"],
  "شريحة 4G/5G": ["4G/5G SIM","4G/5G सिम"],
  "سياسة WebRTC": ["WebRTC policy","WebRTC नीति"],
  "عبر البروكسي (آمن)": ["Through proxy (safe)","प्रॉक्सी से (सुरक्षित)"],
  "تمرير طبيعي (UDP/VPN)": ["Normal pass-through (UDP/VPN)","सामान्य पास-थ्रू (UDP/VPN)"],
  "حظر WebRTC": ["Block WebRTC","WebRTC ब्लॉक करें"],
  "البروكسي": ["Proxy","प्रॉक्सी"],
  "بدون بروكسي": ["No proxy","बिना प्रॉक्सी"],
  "إدخال يدوي": ["Enter manually","खुद दर्ज करें"],
  "بروكسيات حسابك": ["Your account proxies","आपके खाते की प्रॉक्सी"],
  "اترك بيانات الدخول فارغة إذا كان البروكسي لا يتطلب مصادقة.": ["Leave the credentials empty if the proxy needs no authentication.","अगर प्रॉक्सी को लॉगिन नहीं चाहिए तो ये फ़ील्ड खाली छोड़ें।"],
  "اسم المستخدم (اختياري)": ["Username (optional)","यूज़रनेम (वैकल्पिक)"],
  "كلمة مرور البروكسي (اختياري)": ["Proxy password (optional)","प्रॉक्सी पासवर्ड (वैकल्पिक)"],
  "فحص البروكسي ومطابقة إعداداته": ["Check proxy and match settings","प्रॉक्सी जाँचें और सेटिंग मिलाएँ"],
  "اللغة": ["Language","भाषा"],
  "مخصص": ["Custom","कस्टम"],
  "رمز اللغة": ["Language code","भाषा कोड"],
  "المنطقة الزمنية": ["Time zone","समय क्षेत्र"],
  "موقع مخصص": ["Custom location","कस्टम स्थान"],
  "إيقاف": ["Stop","रोकें"],
  "إيقاف الموقع": ["Location off","स्थान बंद"],
  "خط العرض": ["Latitude","अक्षांश"],
  "خط الطول": ["Longitude","देशांतर"],
  "أدخل عنوان البروكسي أو اختر الاتصال المباشر.": ["Enter the proxy address or choose a direct connection.","प्रॉक्सी पता डालें या सीधा कनेक्शन चुनें।"],
  "حفظ ومزامنة التغييرات": ["Save and sync changes","बदलाव सहेजकर सिंक करें"],
  "الباقات": ["Packages","पैकेज"],
  "رصيد المحفظة": ["Wallet balance","वॉलेट बैलेंस"],
  "الباقة الحالية": ["Current package","मौजूदा पैकेज"],
  "لا توجد باقة نشطة": ["No active package","कोई सक्रिय पैकेज नहीं"],
  "جارٍ تحميل الباقات…": ["Loading packages…","पैकेज लोड हो रहे हैं…"],
  "تأكيد الاشتراك": ["Confirm subscription","सदस्यता की पुष्टि करें"],
  "تأكيد والدفع": ["Confirm and pay","पुष्टि करके भुगतान करें"],
  "مميزة": ["Featured","खास"],
  "هذه باقتك الحالية": ["This is your current package","यह आपका मौजूदा पैकेज है"],
  "اختيار الباقة": ["Choose package","पैकेज चुनें"],
  "تغيير الباقة": ["Change package","पैकेज बदलें"],
  "تجديد هذه الباقة": ["Renew this package","यह पैकेज नवीनीकृत करें"],
  "شهر واحد": ["1 month","1 महीना"],
  "شهران": ["2 months","2 महीने"],
  "3 أشهر": ["3 months","3 महीने"],
  "6 أشهر": ["6 months","6 महीने"],
  "سنة": ["1 year","1 साल"],
  "المبلغ (USDT)": ["Amount (USDT)","रकम (USDT)"],
  "متابعة إلى الدفع": ["Continue to payment","भुगतान पर जाएँ"],
  "العنوان غير مهيأ. تواصل مع الدعم.": ["The address is not set up. Contact support.","पता तैयार नहीं है। सहायता से संपर्क करें।"],
  "نسخ": ["Copy","कॉपी"],
  "TXID / رقم المعاملة": ["TXID / transaction number","TXID / लेन-देन संख्या"],
  "تأكيد الطلب والتحقق": ["Confirm and verify","पुष्टि करके जाँचें"],
  "إلغاء الطلب": ["Cancel request","अनुरोध रद्द करें"],
  "هذه النسخة من المتصفح لم تعد مدعومة. يُرجى تحميل وتثبيت أحدث نسخة للمتابعة.": ["This browser version is no longer supported. Please download and install the latest version to continue.","यह ब्राउज़र संस्करण अब समर्थित नहीं है। जारी रखने के लिए कृपया नवीनतम संस्करण डाउनलोड और इंस्टॉल करें।"],
  "الإحالات": ["Referrals","रेफ़रल"],
  "كود الدعوة والأرباح وطلبات السحب": ["Invite code, earnings and withdrawals","आमंत्रण कोड, कमाई और निकासी"],
  "كود الدعوة (اختياري)": ["Invite code (optional)","आमंत्रण कोड (वैकल्पिक)"],
  "رصيد الإحالة": ["Referral balance","रेफ़रल बैलेंस"],
  "كود الدعوة الخاص بك": ["Your invite code","आपका आमंत्रण कोड"],
  "سحب الأرباح": ["Withdraw earnings","कमाई निकालें"],
  "لا توجد طرق سحب متاحة حاليًا.": ["No withdrawal methods are available right now.","अभी निकासी का कोई तरीका उपलब्ध नहीं है।"],
  "المبلغ (USD)": ["Amount (USD)","रकम (USD)"],
  "عنوان الاستلام": ["Receiving address","प्राप्ति पता"],
  "تأكيد طلب السحب": ["Confirm withdrawal","निकासी की पुष्टि करें"],
  "سجل طلبات السحب": ["Withdrawal history","निकासी इतिहास"],
  "سجل الأرباح": ["Earnings history","कमाई इतिहास"],
  "جارٍ تحميل privA وبروفايلاتك…": ["Loading privA and your profiles…","privA और आपकी प्रोफ़ाइलें लोड हो रही हैं…"],
  "تحديث إجباري مطلوب": ["Update required","अपडेट ज़रूरी है"],
  "تحميل التحديث الآن": ["Download update now","अभी अपडेट डाउनलोड करें"],
  "إعادة التحقق": ["Check again","फिर जाँचें"],
  "متصفح ملفات معزولة ومزامنة سحابية مشفّرة طرف-لطرف": ["Isolated-profile browser with end-to-end encrypted cloud sync","एंड-टू-एंड एन्क्रिप्टेड क्लाउड सिंक वाला अलग-प्रोफ़ाइल ब्राउज़र"],
  "ثمانية أحرف على الأقل. كلمة المرور نفسها تشتق مفتاح تشفير المزامنة على جهازك ولا تُرسل إلا لتسجيل الدخول.": ["At least eight characters. Your password derives the sync encryption key on this device and is only sent to sign in.","कम से कम आठ अक्षर। पासवर्ड से इसी डिवाइस पर सिंक कुंजी बनती है और वह सिर्फ़ साइन-इन के लिए भेजा जाता है।"],
  "المظهر": ["Theme","थीम"],
  "حسب النظام": ["System","सिस्टम के अनुसार"],
  "فاتح": ["Light","हल्की"],
  "داكن": ["Dark","गहरी"],
  "· البروفايلات": ["· Profiles","· प्रोफ़ाइलें"],
  "المحفظة والباقات": ["Wallet & packages","वॉलेट और पैकेज"],
  "تحديث البروكسيات": ["Refresh proxies","प्रॉक्सी रीफ़्रेश करें"],
  "كل المجموعات": ["All groups","सभी समूह"],
  "كل الوسوم": ["All tags","सभी टैग"],
  "الكل": ["All","सभी"],
  "مفتوح": ["Open","खुली"],
  "مغلق": ["Closed","बंद"],
  "مسح الفلاتر": ["Clear filters","फ़िल्टर हटाएँ"],
  "مريحة": ["Comfortable","आरामदायक"],
  "مدمجة": ["Compact","सघन"],
  "بطاقات": ["Cards","कार्ड"],
  "جدول": ["Table","तालिका"],
  "أعمدة": ["Columns","कॉलम"],
  "الأعمدة الظاهرة": ["Visible columns","दिखने वाले कॉलम"],
  "الحالة": ["Status","स्थिति"],
  "البصمة / النظام": ["Fingerprint / OS","फ़िंगरप्रिंट / OS"],
  "آخر فتح": ["Last opened","आख़िरी बार खोला"],
  "المزامنة": ["Sync","सिंक"],
  "إجراءات": ["Actions","कार्रवाइयाँ"],
  "تصدير": ["Export","निर्यात"],
  "استيراد": ["Import","आयात"],
  "بروفايل جديد": ["New profile","नई प्रोफ़ाइल"],
  "فتح المحدّد": ["Open selected","चुनी हुई खोलें"],
  "إغلاق المحدّد": ["Close selected","चुनी हुई बंद करें"],
  "تصدير المحدّد JSON": ["Export selected JSON","चुनी हुई JSON निर्यात करें"],
  "إلغاء التحديد": ["Clear selection","चयन हटाएँ"],
  "يُفتح كل بروفايل في نافذته المعزولة؛ الفشل في واحد لا يوقف البقية. Shift+نقر على مربع تحديد يحدّد مدى كاملًا.": ["Each profile opens in its own isolated window; one failure does not stop the rest. Shift+click selects a range.","हर प्रोफ़ाइल अपनी अलग विंडो में खुलती है; एक की विफलता बाकी को नहीं रोकती। Shift+क्लिक से पूरी रेंज चुनें।"],
  "بروفايلك الأول بانتظارك": ["Your first profile awaits","आपकी पहली प्रोफ़ाइल इंतज़ार में है"],
  "أنشئ بروفايل تصفح مع بروكسي وبصمة سطح مكتب وأندرويد مستقلة، وستُحفظ بياناته وكوكيزه مشفّرة في حسابك.": ["Create a browsing profile with its own proxy and desktop and Android fingerprint; its data and cookies are stored encrypted in your account.","अपनी प्रॉक्सी और फ़िंगरप्रिंट वाली प्रोफ़ाइल बनाएँ; उसका डेटा और कुकीज़ एन्क्रिप्ट होकर खाते में रहेंगे।"],
  "البروفايل": ["Profile","प्रोफ़ाइल"],
  "الحساب": ["Account","खाता"],
  "شحن المحفظة · USDT BEP20": ["Top up wallet · USDT BEP20","वॉलेट टॉप-अप · USDT BEP20"],
  "أرسل USDT على شبكة BEP20 فقط. التحويل على شبكة أخرى قد يضيع نهائيًا.": ["Send USDT on BEP20 only. Transfers on another network may be lost for good.","USDT केवल BEP20 पर भेजें। दूसरे नेटवर्क पर भेजी रकम हमेशा के लिए खो सकती है।"],
  "يُخصم السعر من رصيد المحفظة، وتحل الباقة الجديدة محل الحالية.": ["The price is taken from your wallet and the new package replaces the current one.","कीमत वॉलेट से कटती है और नया पैकेज मौजूदा की जगह लेता है।"],
  "المسجلون بكودك:": ["Signed up with your code:","आपके कोड से जुड़े:"],
  "إجمالي الأرباح:": ["Total earned:","कुल कमाई:"],
  "إجمالي المسحوب:": ["Total withdrawn:","कुल निकासी:"],
  "طريقة السحب": ["Withdrawal method","निकासी का तरीका"],
  "تم التحويل": ["Transferred","भेज दिया गया"],
  "مرفوض": ["Rejected","अस्वीकृत"],
  "قيد المراجعة": ["Under review","समीक्षाधीन"],
  "لا توجد طلبات سحب بعد.": ["No withdrawal requests yet.","अभी कोई निकासी अनुरोध नहीं।"],
  "لا توجد أرباح بعد. شارك كودك لتبدأ.": ["No earnings yet. Share your code to start.","अभी कोई कमाई नहीं। शुरू करने के लिए कोड साझा करें।"],
  "أُعيد المبلغ إلى رصيد الإحالة.": ["The amount was returned to your referral balance.","रकम रेफ़रल बैलेंस में लौटा दी गई।"],
  "سبب الرفض: {0}": ["Rejection reason: {0}","अस्वीकृति का कारण: {0}"],
  "ملاحظة الإدارة: {0}": ["Admin note: {0}","एडमिन की टिप्पणी: {0}"],
  "تربح {0}% من كل شحن رصيد يقوم به من أنشأ حسابه بكودك.": ["You earn {0}% of every top-up made by people who signed up with your code.","आपके कोड से जुड़े लोगों के हर टॉप-अप पर आपको {0}% मिलता है।"],
  "من شحن {0} USD": ["From a {0} USD top-up","{0} USD के टॉप-अप से"],
  "الحد الأدنى للسحب {0} USD.": ["Minimum withdrawal is {0} USD.","न्यूनतम निकासी {0} USD है।"],
  "سيُخصم {0} USD من رصيد الإحالة ويُرسل الطلب للإدارة.": ["{0} USD will be deducted from your referral balance and sent for review.","रेफ़रल बैलेंस से {0} USD कटेंगे और अनुरोध एडमिन को जाएगा।"],
  "تأكد من صحة العنوان.": ["Make sure the address is correct.","पता सही है, यह जाँच लें।"],
  "تأكيد": ["Confirm","पुष्टि करें"],
  "تم إرسال طلب السحب.": ["Withdrawal request sent.","निकासी अनुरोध भेज दिया गया।"],
  "تم نسخ الكود.": ["Code copied.","कोड कॉपी हो गया।"],
  "اختر طريقة السحب.": ["Choose a withdrawal method.","निकासी का तरीका चुनें।"],
  "أدخل مبلغًا صالحًا.": ["Enter a valid amount.","सही रकम डालें।"],
  "رصيد الإحالة لا يكفي.": ["Not enough referral balance.","रेफ़रल बैलेंस काफ़ी नहीं है।"],
  "أدخل عنوان الاستلام.": ["Enter the receiving address.","प्राप्ति पता डालें।"],
  "هذا البروفايل مفتوح الآن في نافذة تصفح. حفظ التغييرات لا يغيّر النافذة المفتوحة؛ تسري الإعدادات الجديدة عند إغلاقه وإعادة فتحه.": ["This profile is open. Changes apply after you close and reopen it.","यह प्रोफ़ाइल खुली है। बदलाव इसे बंद करके दोबारा खोलने पर लागू होंगे।"],
  "ملخص الجاهزية": ["Readiness summary","तैयारी सारांश"],
  "البصمة": ["Fingerprint","फ़िंगरप्रिंट"],
  "المنطقة": ["Region","क्षेत्र"],
  "الهوية والتنظيم": ["Identity & organisation","पहचान और व्यवस्था"],
  "الاسم والمجموعة والوسوم التي ستجده بها في القائمة.": ["The name, group and tags used to find it in the list.","सूची में खोजने के लिए नाम, समूह और टैग।"],
  "اسم الملف *": ["Profile name *","प्रोफ़ाइल का नाम *"],
  "الوسوم (افصل بفاصلة)": ["Tags (comma separated)","टैग (कॉमा से अलग करें)"],
  "الحماية والبصمة": ["Protection & fingerprint","सुरक्षा और फ़िंगरप्रिंट"],
  "عزل البصمة أو الحماية بدون عزل، ونوع الشبكة وWebRTC.": ["Fingerprint isolation or protection without it, network type and WebRTC.","फ़िंगरप्रिंट अलगाव या उसके बिना सुरक्षा, नेटवर्क प्रकार और WebRTC।"],
  "تظهر قيم جهازك الحقيقية فقط (الجهاز والأنوية والأبعاد والكانفس وWebGL ووكلاء المستخدم) دون أي استبدال أو ضوضاء. وتبقى كل الحماية والاتصال كما تختارها في هذا الملف: البروكسي والمنطقة واللغة والمنطقة الزمنية وWebRTC ونوع الشبكة والموقع ومنع التسريب. العزل بين الملفات (كوكيز وتخزين منفصل لكل ملف) يبقى كما هو.": ["Your real device values are shown (hardware, cores, screen, canvas, WebGL, user agent) with no spoofing or noise. Proxy, region, language, time zone, WebRTC, network type, location and leak protection stay as set here, and cookies and storage remain separate per profile.","आपके डिवाइस के असली मान (हार्डवेयर, कोर, स्क्रीन, कैनवस, WebGL, यूज़र एजेंट) बिना बदलाव दिखते हैं। प्रॉक्सी, भाषा, समय क्षेत्र, WebRTC, नेटवर्क, स्थान और लीक सुरक्षा यहाँ चुने अनुसार रहती है, और हर प्रोफ़ाइल की कुकीज़ अलग रहती हैं।"],
  "بصمة سطح المكتب": ["Desktop fingerprint","डेस्कटॉप फ़िंगरप्रिंट"],
  "جهاز سطح المكتب (preset)": ["Desktop device (preset)","डेस्कटॉप डिवाइस (प्रीसेट)"],
  "إعادة التوليد": ["Regenerate","दोबारा बनाएँ"],
  "توليد بصمة سطح مكتب جديدة": ["Generate new desktop fingerprint","नया डेस्कटॉप फ़िंगरप्रिंट बनाएँ"],
  "البصمة مقفلة ولا تتغيّر إلا بضغط زر إعادة التوليد صراحةً وتأكيدك. إعادة التوليد تغيّر بصمة سطح المكتب فقط وتبقي بصمة أندرويد وبذرة الملف كما هي.": ["The fingerprint is locked and only changes when you press regenerate and confirm. It changes the desktop fingerprint only; the Android fingerprint and seed stay the same.","फ़िंगरप्रिंट लॉक है और आपकी पुष्टि से ही बदलता है। केवल डेस्कटॉप फ़िंगरप्रिंट बदलता है; Android वाला और सीड वही रहते हैं।"],
  "ستُولّد بصمة سطح مكتب جديدة عند الحفظ. المواقع قد تلاحظ تغيّر الجهاز.": ["A new desktop fingerprint will be created on save. Sites may notice a device change.","सहेजने पर नया फ़िंगरप्रिंट बनेगा। साइटें डिवाइस बदलाव पहचान सकती हैं।"],
  "مباشر، أو يدوي، أو من حسابك — مع فحص خروج قبل الحفظ.": ["Direct, manual or from your account — with an exit check before saving.","सीधा, मैनुअल या खाते से — सहेजने से पहले जाँच के साथ।"],
  "من حسابي": ["From my account","मेरे खाते से"],
  "مباشر": ["Direct","सीधा"],
  "يدوي": ["Manual","मैनुअल"],
  "سيستخدم المتصفح الإنترنت مباشرةً من جهازك. لن يمر الاتصال عبر بروكسي، وقد يظهر عنوان اتصالك الحقيقي للمواقع. اللغة التلقائية تصبح en-US والمنطقة الزمنية التلقائية UTC والموقع التلقائي مغلقًا.": ["The browser connects directly without a proxy, so sites may see your real address. Automatic language becomes en-US, time zone UTC and location off.","ब्राउज़र बिना प्रॉक्सी सीधे जुड़ेगा, इसलिए साइटें आपका असली पता देख सकती हैं। स्वचालित भाषा en-US, समय क्षेत्र UTC और स्थान बंद होगा।"],
  "البروتوكول": ["Protocol","प्रोटोकॉल"],
  "عنوان البروكسي *": ["Proxy host *","प्रॉक्सी पता *"],
  "المنفذ *": ["Port *","पोर्ट *"],
  "مسح كلمة المرور المحفوظة": ["Clear saved password","सहेजा पासवर्ड हटाएँ"],
  "مسح اسم المستخدم المحفوظ": ["Clear saved username","सहेजा यूज़रनेम हटाएँ"],
  "لا توجد بروكسيات نشطة في حسابك الآن. حدّث القائمة من اللوحة أو أدخل بروكسيًا يدويًا.": ["No active proxies on your account. Refresh the list or enter a proxy manually.","खाते में कोई सक्रिय प्रॉक्सी नहीं। सूची रीफ़्रेश करें या मैनुअल डालें।"],
  "يُرسل الفحص طلب HTTPS إلى ipwho.is (وعند الحاجة ipapi.co) عبر البروكسي فقط؛ ستشاهد الخدمة عنوان خروج البروكسي لتقدير البلد والوقت.": ["The check sends an HTTPS request to ipwho.is (or ipapi.co) through the proxy only, to estimate country and time.","जाँच केवल प्रॉक्सी से ipwho.is (या ipapi.co) को HTTPS अनुरोध भेजती है ताकि देश और समय का अनुमान हो।"],
  "اللغة والمنطقة الزمنية والموقع": ["Language, time zone & location","भाषा, समय क्षेत्र और स्थान"],
  "تلقائيًا حسب خروج البروكسي، أو قيم مخصصة ثابتة.": ["Automatic from the proxy exit, or fixed custom values.","प्रॉक्सी के अनुसार स्वचालित, या तय कस्टम मान।"],
  "لغة الويب": ["Web language","वेब भाषा"],
  "مطابقة البروكسي (تلقائي)": ["Match proxy (automatic)","प्रॉक्सी के अनुसार (स्वचालित)"],
  "منطقة IANA": ["IANA zone","IANA ज़ोन"],
  "الموقع (Geolocation)": ["Location (geolocation)","स्थान (जियोलोकेशन)"],
  "تلقائي عبر IP البروكسي": ["Automatic from proxy IP","प्रॉक्सी IP से स्वचालित"],
  "الموقع التلقائي هو موقع IP التقريبي المكتشف عبر البروكسي، وليس GPS دقيقًا. لا يقرأ المتصفح موقع جهازك الحقيقي في أي وضع.": ["Automatic location is the approximate proxy IP location, not precise GPS. The browser never reads your real device location.","स्वचालित स्थान प्रॉक्सी IP का अनुमान है, सटीक GPS नहीं। ब्राउज़र आपका असली स्थान कभी नहीं पढ़ता।"],
  "حفظ ومزامنة": ["Save & sync","सहेजें और सिंक करें"],
  "ابحث بالاسم أو المجموعة أو الوسم أو البروكسي أو IP الخروج أو الملاحظات": ["Search name, group, tag, proxy, exit IP or notes","नाम, समूह, टैग, प्रॉक्सी, IP या टिप्पणी खोजें"],
  "إغلاق النافذة": ["Close window","विंडो बंद करें"],
  "الآن": ["Now","अभी"],
  "أمس": ["Yesterday","कल"],
  "منذ {0} دقيقة": ["{0} min ago","{0} मिनट पहले"],
  "منذ {0} ساعة": ["{0} h ago","{0} घंटे पहले"],
  "منذ {0} أيام": ["{0} days ago","{0} दिन पहले"],
  "{0} بروفايل": ["{0} profiles","{0} प्रोफ़ाइलें"],
  "{0} مفتوح الآن": ["{0} open now","{0} अभी खुली"],
  "{0} بنسخة كوكيز محفوظة": ["{0} with saved cookies","{0} की कुकीज़ सहेजी हुई"],
  "آخر مزامنة: {0}": ["Last sync: {0}","आख़िरी सिंक: {0}"],
  "بروفايلاتك وكوكيزك وبصماتك متزامنة مشفّرة مع حسابك.": ["Your profiles, cookies and fingerprints are synced encrypted with your account.","आपकी प्रोफ़ाइलें, कुकीज़ और फ़िंगरप्रिंट एन्क्रिप्टेड रूप में सिंक हैं।"],
  "عرض {0} من {1}": ["Showing {0} of {1}","{1} में से {0}"],
  "تم تحديد {0} بروفايل": ["{0} profiles selected","{0} प्रोफ़ाइलें चुनी गईं"],
  "مسح البحث والتصفية": ["Clear search and filters","खोज और फ़िल्टर हटाएँ"],
  "+ إنشاء أول بروفايل": ["+ Create first profile","+ पहली प्रोफ़ाइल बनाएँ"],
  "جارٍ الفتح…": ["Opening…","खुल रही है…"],
  "جارٍ الإغلاق…": ["Closing…","बंद हो रही है…"],
  "جارٍ الفتح": ["Opening","खुल रही है"],
  "جارٍ الإغلاق": ["Closing","बंद हो रही है"],
  "مفتوح الآن": ["Open now","अभी खुली"],
  "بدون بروكسي · IP جهازك ظاهر": ["No proxy · your IP is visible","बिना प्रॉक्सी · आपका IP दिखता है"],
  "آخر خروج معروف للبروكسي": ["Last known proxy exit","प्रॉक्सी का आख़िरी ज्ञात निकास"],
  "الخروج غير معروف بعد": ["Exit not known yet","निकास अभी अज्ञात"],
  "عزل بصمة مفعّل": ["Fingerprint isolation on","फ़िंगरप्रिंट अलगाव चालू"],
  "بانتظار المزامنة": ["Waiting to sync","सिंक बाकी"],
  "متزامن · سطح المكتب v{0}": ["Synced · desktop v{0}","सिंक · डेस्कटॉप v{0}"],
  "سحابة v{0}": ["Cloud v{0}","क्लाउड v{0}"],
  "تُستعاد عند الفتح": ["Restores on open","खोलने पर बहाल होगा"],
  "بلا كوكيز بعد": ["No cookies yet","अभी कुकीज़ नहीं"],
  "لم يُفتح بعد": ["Never opened","अभी नहीं खोली"],
  "فتح": ["Open","खोलें"],
  "مزامنة": ["Sync","सिंक"],
  "حسنًا": ["OK","ठीक है"],
  "تعذّر فتح البروفايل": ["Could not open the profile","प्रोफ़ाइल नहीं खुली"],
  "نافذة «{0}» مفتوحة أصلًا.": ["“{0}” is already open.","“{0}” पहले से खुली है।"],
  "فُتح «{0}» في privA.": ["“{0}” opened in privA.","“{0}” privA में खुल गई।"],
  "أُغلق «{0}».": ["“{0}” closed.","“{0}” बंद हो गई।"],
  "حذف البروفايل؟": ["Delete profile?","प्रोफ़ाइल हटाएँ?"],
  "حذف نهائي": ["Delete permanently","हमेशा के लिए हटाएँ"],
  "سيُحذف «{0}» وكوكيزه وبصمته من هذا الجهاز ومن السحابة نهائيًا. لا يمكن التراجع عن ذلك.": ["“{0}” with its cookies and fingerprint will be permanently deleted from this device and the cloud. This cannot be undone.","“{0}” उसकी कुकीज़ और फ़िंगरप्रिंट सहित डिवाइस और क्लाउड से हमेशा के लिए हट जाएगी। इसे वापस नहीं लिया जा सकता।"],
  "تم حذف البروفايل وبياناته من الجهاز والسحابة.": ["Profile deleted from this device and the cloud.","प्रोफ़ाइल डिवाइस और क्लाउड से हटा दी गई।"],
  "نسخ البروفايل": ["Duplicate profile","प्रोफ़ाइल की प्रति बनाएँ"],
  "مسح بيانات التصفح المحلية": ["Clear local browsing data","स्थानीय ब्राउज़िंग डेटा हटाएँ"],
  "اكتب اسمًا للبروفايل.": ["Enter a profile name.","प्रोफ़ाइल का नाम लिखें।"],
  "جاهز للحفظ والمزامنة": ["Ready to save and sync","सहेजने के लिए तैयार"],
  "تعديل البروفايل": ["Edit profile","प्रोफ़ाइल बदलें"],
  "إنشاء بروفايل احترافي": ["Create profile","प्रोफ़ाइल बनाएँ"],
  "إنشاء البروفايل ومزامنته": ["Create and sync profile","प्रोफ़ाइल बनाकर सिंक करें"],
  "تم حفظ البروفايل وبصمته ومزامنتهما سحابيًا.": ["Profile saved and synced.","प्रोफ़ाइल सहेजकर सिंक कर दी गई।"],
  "أكمل الاسم والبريد الإلكتروني وكلمة مرور من 8 أحرف على الأقل.": ["Enter your name, email and a password of at least 8 characters.","नाम, ईमेल और कम से कम 8 अक्षरों का पासवर्ड डालें।"],
  "أكمل البريد الإلكتروني وكلمة المرور.": ["Enter your email and password.","ईमेल और पासवर्ड डालें।"],
  "البريد الإلكتروني أو كلمة المرور غير صحيحة.": ["Wrong email or password.","ईमेल या पासवर्ड गलत है।"],
  "رمز الدعوة غير صحيح. صححه أو اتركه فارغًا.": ["Invalid invite code. Fix it or leave it empty.","आमंत्रण कोड गलत है। सुधारें या खाली छोड़ें।"],
  "أهلًا بك في privA.": ["Welcome to privA.","privA में आपका स्वागत है।"],
  "بروفايلاتك وكوكيزك وبصماتك المتزامنة محفوظة مشفّرة في حسابك، ويمكنك استعادتها عند الدخول من أي جهاز.": ["Your synced profiles stay encrypted in your account and can be restored on any device.","आपकी सिंक प्रोफ़ाइलें खाते में एन्क्रिप्टेड रहती हैं और किसी भी डिवाइस पर बहाल हो सकती हैं।"],
  "انتهت جلستك. سجّل الدخول من جديد.": ["Your session ended. Sign in again.","सत्र समाप्त हुआ। फिर साइन इन करें।"],
  "الرصيد {0} USD — اختر باقتك": ["Balance {0} USD — choose a package","बैलेंस {0} USD — पैकेज चुनें"],
  "الرصيد {0} USD": ["Balance {0} USD","बैलेंस {0} USD"],
  "{0} / {1} بروفايل": ["{0} / {1} profiles","{0} / {1} प्रोफ़ाइलें"],
  "تنتهي {0}": ["Expires {0}","{0} को समाप्त"],
  "تعذر تحميل بيانات باقتك بعد — اضغط لإعادة المحاولة.": ["Could not load your package yet — click to retry.","पैकेज लोड नहीं हुआ — फिर कोशिश के लिए क्लिक करें।"],
  "لا توجد باقات متاحة حاليًا.": ["No packages available right now.","अभी कोई पैकेज उपलब्ध नहीं।"],
  "حوّل {0} USDT بالضبط إلى العنوان التالي، ثم أدخل TXID للتحقق.": ["Send exactly {0} USDT to this address, then enter the TXID.","इस पते पर ठीक {0} USDT भेजें, फिर TXID डालें।"],
  "{0} يوم": ["{0} days","{0} दिन"],
  "حتى {0} بروفايل نشط": ["Up to {0} active profiles","{0} तक सक्रिय प्रोफ़ाइलें"],
  "رصيدك الحالي: {0} USD": ["Your balance: {0} USD","आपका बैलेंस: {0} USD"],
  "سيُخصم السعر من رصيد المحفظة. تحل هذه الباقة محل باقتك الحالية، ولا تُضاف المدة المتبقية.": ["The price is taken from your wallet. This package replaces the current one; remaining time is not added.","कीमत वॉलेट से कटेगी। यह पैकेज मौजूदा की जगह लेगा; बचा समय नहीं जुड़ेगा।"],
  "تم تفعيل باقة {0} بنجاح.": ["Package {0} activated.","पैकेज {0} चालू हो गया।"],
  "نُسخ العنوان.": ["Address copied.","पता कॉपी हो गया।"],
};

const PATTERNS = Object.keys(DICTIONARY).filter((key) => key.includes('{0}'))
  .sort((a, b) => b.length - a.length)
  .map((key) => ({
    key,
    regex: new RegExp('^' + key.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/^\{0\}(?= )/, '([0-9.]+)').replace(/\{\d\}/g, '(.+?)') + '$'),
  }));

function translate(text, column) {
  const core = text.replace(/\s+/g, ' ').trim();
  if (!core || column < 0) return text;
  const lead = /^\s*/.exec(text)[0];
  const tail = /\s*$/.exec(text)[0];
  if (Object.prototype.hasOwnProperty.call(DICTIONARY, core)) return lead + DICTIONARY[core][column] + tail;
  for (const { key, regex } of PATTERNS) {
    const match = regex.exec(core);
    if (match) {
      return lead + DICTIONARY[key][column].replace(/\{(\d)\}/g,
        (_, i) => translate(match[Number(i) + 1], column)) + tail;
    }
  }
  if (core.includes(' · ')) {
    return lead + core.split(' · ').map((part) => translate(part, column)).join(' · ') + tail;
  }
  return text;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { translate, DICTIONARY };
  return;
}

const LANGUAGES = ['ar', 'en', 'hi'];
const ATTRIBUTES = ['title', 'placeholder', 'aria-label'];
const originals = new WeakMap(); // node -> { slot: { source, shown } }
let language = 'ar';
try { language = localStorage.getItem('priva.lang') || 'ar'; } catch (_) {}
if (!LANGUAGES.includes(language)) language = 'ar';

function apply(node, slot, read, write) {
  const record = originals.get(node) || {};
  originals.set(node, record);
  const current = read();
  if (!record[slot] || record[slot].shown !== current) record[slot] = { source: current, shown: current };
  const shown = translate(record[slot].source, LANGUAGES.indexOf(language) - 1);
  record[slot].shown = shown;
  if (shown !== current) write(shown);
}

function visit(node) {
  const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  if (!element || element.nodeType !== Node.ELEMENT_NODE || element.closest('[data-no-i18n], script, style')) return;
  if (node.nodeType === Node.TEXT_NODE) {
    apply(node, 'text', () => node.nodeValue, (value) => { node.nodeValue = value; });
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  ATTRIBUTES.filter((name) => node.hasAttribute(name)).forEach((name) => {
    apply(node, name, () => node.getAttribute(name), (value) => node.setAttribute(name, value));
  });
  node.childNodes.forEach(visit);
}

function setLanguage(next) {
  language = LANGUAGES.includes(next) ? next : 'ar';
  try { localStorage.setItem('priva.lang', language); } catch (_) {}
  document.documentElement.lang = language;
  document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
  document.querySelectorAll('.language-select').forEach((select) => { select.value = language; });
  visit(document.body);
}

new MutationObserver((mutations) => {
  mutations.forEach((mutation) => {
    if (mutation.type === 'childList') mutation.addedNodes.forEach(visit);
    else visit(mutation.target);
  });
}).observe(document.body, {
  subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES,
});

document.querySelectorAll('.language-select').forEach((select) => {
  select.addEventListener('change', () => setLanguage(select.value));
});
setLanguage(language);
}());
