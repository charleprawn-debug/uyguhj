(function () {
  'use strict';

  const API_BASE = ((window.PRIVA_CONFIG && window.PRIVA_CONFIG.apiBaseUrl) || 'https://uyguhj.onrender.com/api/v1').replace(/\/+$/, '');

  const I18N = {
    ar: {
      brandTag: 'متصفح العزل السحابي',
      navDownloads: 'التحميل',
      navFeatures: 'المميزات',
      navSecurity: 'الأمان',
      navFaq: 'الأسئلة الشائعة',
      navCta: 'حمّل الآن',
      heroBadge: 'حماية متقدمة • عزل حقيقي • مزامنة مشفّرة E2E',
      heroTitle: 'تصفّح بلا قيود مع <span class="gradient-text">عزل كامل</span> لكل حساب وملف',
      heroSub: 'متصفح Priva يمنحك مساحات عمل مستقلة ببصمة متسقة، بروكسي SOCKS5 و HTTP بدون تسريب، ومزامنة سحابية مشفّرة طرفًا لطرف عبر أندرويد وويندوز ولينكس.',
      heroPrimaryCta: 'تحميل أحدث نسخة',
      heroSecondaryCta: 'استكشف المميزات',
      metricEnc: 'تشفير طرف لطرف',
      metricPlatformsWord: 'منصات',
      metricPlatforms: 'أندرويد · ويندوز · لينكس',
      metricLeak: 'تسريب WebRTC / DNS',
      mockupLive: 'معزول',
      mockProf1: 'حساب الإعلانات #1',
      mockProf2: 'متجر أمريكا',
      mockProf3: 'مساحة العمل',
      teleProxy: 'البروكسي النشط',
      teleTz: 'المنطقة الزمنية',
      teleFp: 'حالة البصمة',
      teleSync: 'المزامنة السحابية',
      floatShieldTitle: 'عزل حقيقي',
      floatShieldSub: 'كوكيز وبصمة مستقلة',
      floatSyncTitle: 'مزامنة فورية',
      floatSyncSub: 'استعد جلساتك على أي جهاز',
      dlKicker: 'التحميل المباشر الرسمي',
      dlTitle: 'اختر نسختك وابدأ فورًا',
      dlSub: 'جميع الروابط تُدار مباشرة من الخادم الرسمي لضمان حصولك دائمًا على أحدث نسخة محمية وموثوقة.',
      featKicker: 'مصمّم للمحترفين',
      featTitle: 'كل ما تحتاجه لإدارة حساباتك بأمان تام',
      f1Title: 'عزل كامل لكل ملف تصفح',
      f1Desc: 'كل ملف يملك مجلد كوكيز وتخزين محلي وIndexedDB وجلسات منفصلة كليًا بدون أي تداخل بين الحسابات.',
      f2Title: 'بصمة متسقة ومقفلة سحابيًا',
      f2Desc: 'مطابقة تلقائية للغة والمنطقة الزمنية والموقع وWebGL والكانفس لضمان هوية طبيعية ثابتة لكل ملف.',
      f3Title: 'مزامنة مشفّرة طرفًا لطرف',
      f3Desc: 'تشفير AES-256-GCM على جهازك قبل الرفع؛ لا يمكن لأي جهة خارجية قراءة الكوكيز أو بيانات البروكسي.',
      f4Title: 'دعم SOCKS5 و HTTP بدون تسريب',
      f4Desc: 'جسر بروكسي محكم مع سياسة Fail-Closed تمنع التصفح تلقائيًا في حال تعثر البروكسي أو عدم اتساق الإعدادات.',
      f5Title: 'أندرويد وويندوز ولينكس',
      f5Desc: 'ابدأ عملك على الهاتف وأكمله على الكمبيوتر بنفس الحساب ونفس الملفات المحفوظة بضغطة واحدة.',
      f6Title: 'تحصين ضد الهندسة العكسية',
      f6Desc: 'حماية متعددة الطبقات ضد تعديل الحزم وأدوات الحقن والتصحيح، مع تحديثات أمنية فورية وإجبارية.',
      secKicker: 'معيار أمان احترافي',
      secTitle: 'جاهز للعمل خلال أقل من دقيقة',
      secSub: 'ثلاث خطوات بسيطة تفصلك عن بيئة تصفح معزولة ومحمية بالكامل.',
      s1Title: 'حمّل نسختك',
      s1Desc: 'اختر أندرويد أو ويندوز أو لينكس من روابط التحميل الرسمية أعلاه.',
      s2Title: 'سجّل دخولك',
      s2Desc: 'تُشتق مفاتيح التشفير محليًا على جهازك وتُستعاد ملفاتك السحابية تلقائيًا.',
      s3Title: 'تصفّح بأمان',
      s3Desc: 'افتح كل ملف في جلسة معزولة ببروكسي وبصمة خاصة دون أي تسريب.',
      faqKicker: 'الأسئلة الشائعة',
      faqTitle: 'إجابات سريعة قبل البدء',
      q1: 'كيف أحصل على أحدث نسخة عند طلب التحديث داخل التطبيق؟',
      a1: 'عند ظهور شاشة التحديث الإجباري، اضغط زر «تحديث التطبيق» ليأخذك مباشرة إلى هذه الصفحة، ثم حمّل النسخة الحديثة وثبّتها فوق النسخة القديمة دون فقدان حسابك السحابي.',
      q2: 'هل بياناتي والكوكيز محمية أثناء المزامنة السحابية؟',
      a2: 'نعم، يتم تشفير أرشيف الكوكيز وكلمات مرور البروكسي محليًا على جهازك بتشفير AES-256-GCM قبل مغادرة الجهاز.',
      q3: 'لماذا لا تظهر بعض المنصات أحيانًا في قسم التحميل؟',
      a3: 'تظهر المنصات المفعّلة والمعتمدة فقط في الوقت الحالي لضمان توفير إصدارات مستقرة ومختبرة بالكامل.',
      footerCopy: 'جميع الحقوق محفوظة © 2026',
      footerDl: 'تحميل التطبيق',
      recBadge: 'مناسب لجهازك',
      dlDirect: 'تحميل مباشر',
      noDownloads: 'لا توجد نسخ مفعّلة للتحميل حاليًا. يُرجى المحاولة لاحقًا.',
      loadError: 'تعذر الاتصال بالخادم لجلب روابط التحميل. أعد تحديث الصفحة.',
      platformTitles: {
        android: 'أندرويد (Android)',
        windows: 'ويندوز (Windows)',
        linux: 'لينكس (Linux)',
      },
      platformSubs: {
        android: 'حزمة APK رسمية محصّنة لأجهزة أندرويد 8.0 فأحدث',
        windows: 'مثبّت سطح مكتب كامل لنظام Windows 10 / 11',
        linux: 'حزمة رسمية لأنظمة Linux 64-bit',
      },
    },
    en: {
      brandTag: 'Isolated Cloud Browser',
      navDownloads: 'Download',
      navFeatures: 'Features',
      navSecurity: 'Security',
      navFaq: 'FAQ',
      navCta: 'Download Now',
      heroBadge: 'Advanced Protection • True Isolation • E2E Cloud Sync',
      heroTitle: 'Browse freely with <span class="gradient-text">complete isolation</span> for every profile',
      heroSub: 'Priva gives you independent workspaces with coherent fingerprints, leak-free SOCKS5 & HTTP proxies, and end-to-end encrypted cloud sync across Android, Windows, and Linux.',
      heroPrimaryCta: 'Download Latest Version',
      heroSecondaryCta: 'Explore Features',
      metricEnc: 'End-to-End Encryption',
      metricPlatformsWord: 'Platforms',
      metricPlatforms: 'Android · Windows · Linux',
      metricLeak: 'WebRTC / DNS Leaks',
      mockupLive: 'Isolated',
      mockProf1: 'Ads Account #1',
      mockProf2: 'US Store',
      mockProf3: 'Workspace',
      teleProxy: 'Active Proxy',
      teleTz: 'Time Zone',
      teleFp: 'Fingerprint',
      teleSync: 'Cloud Sync',
      floatShieldTitle: 'True Isolation',
      floatShieldSub: 'Separate cookies & identity',
      floatSyncTitle: 'Instant Sync',
      floatSyncSub: 'Restore sessions on any device',
      dlKicker: 'Official Direct Downloads',
      dlTitle: 'Choose your platform and start now',
      dlSub: 'All download links are served live from the official server so you always get the latest verified release.',
      featKicker: 'Built for Professionals',
      featTitle: 'Everything you need to run accounts safely',
      f1Title: 'Complete Profile Isolation',
      f1Desc: 'Every profile uses separate cookies, local storage, IndexedDB, and isolated sessions with zero crossover.',
      f2Title: 'Cloud-Locked Coherent Fingerprint',
      f2Desc: 'Automatic language, time zone, location, WebGL, and Canvas coherence for a consistent identity.',
      f3Title: 'End-to-End Encrypted Sync',
      f3Desc: 'AES-256-GCM encryption on your device before upload so nobody else can read your cookies or proxy credentials.',
      f4Title: 'Leak-Free SOCKS5 & HTTP Proxies',
      f4Desc: 'Strict fail-closed proxy enforcement prevents accidental exposure whenever a proxy is unreachable.',
      f5Title: 'Android, Windows & Linux',
      f5Desc: 'Start on mobile and continue on desktop with the exact same account and synced profiles.',
      f6Title: 'Hardened Against Tampering',
      f6Desc: 'Multi-layer anti-tamper and anti-reverse-engineering protection backed by instant security updates.',
      secKicker: 'Enterprise-Grade Security',
      secTitle: 'Up and running in under a minute',
      secSub: 'Three quick steps to a fully isolated and encrypted browsing environment.',
      s1Title: 'Download your build',
      s1Desc: 'Pick Android, Windows, or Linux from the official links above.',
      s2Title: 'Sign in once',
      s2Desc: 'Encryption keys derive locally on your device and restore your cloud profiles automatically.',
      s3Title: 'Browse safely',
      s3Desc: 'Launch each profile in its own isolated session with dedicated proxy and identity.',
      faqKicker: 'FAQ',
      faqTitle: 'Quick answers before you start',
      q1: 'How do I update when the app asks for a mandatory update?',
      a1: 'Tap "Update app" on the update screen to open this page, then download and install the latest build over your existing installation without losing your cloud account.',
      q2: 'Are my cookies and proxy passwords encrypted during sync?',
      a2: 'Yes. Archives and proxy credentials are encrypted locally on your device using AES-256-GCM before upload.',
      q3: 'Why are some platforms occasionally hidden in the download list?',
      a3: 'Only actively enabled and verified builds are displayed so you always receive stable, tested releases.',
      footerCopy: 'All rights reserved © 2026',
      footerDl: 'Download App',
      recBadge: 'Recommended for you',
      dlDirect: 'Direct Download',
      noDownloads: 'No downloads are currently enabled. Please check back shortly.',
      loadError: 'Could not reach the server for download links. Please refresh the page.',
      platformTitles: {
        android: 'Android',
        windows: 'Windows',
        linux: 'Linux',
      },
      platformSubs: {
        android: 'Official hardened APK for Android 8.0 and newer',
        windows: 'Full desktop installer for Windows 10 / 11',
        linux: 'Official package for 64-bit Linux systems',
      },
    },
  };

  const ICONS = {
    android: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.6 9.48l1.84-3.18a.5.5 0 00-.86-.5l-1.88 3.24a11.4 11.4 0 00-9.4 0L5.42 5.8a.5.5 0 00-.86.5L6.4 9.48A10.7 10.7 0 001 18h22a10.7 10.7 0 00-5.4-8.52zM7 15.25a1.25 1.25 0 111.25-1.25A1.25 1.25 0 017 15.25zm10 0a1.25 1.25 0 111.25-1.25A1.25 1.25 0 0117 15.25z"/></svg>',
    windows: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 5.55L10.35 4.5V11.6H3V5.55zm8.2-1.18L21 3V11.6H11.2V4.37zM3 12.4H10.35V19.5L3 18.45V12.4zm8.2 0H21V21L11.2 19.63V12.4z"/></svg>',
    linux: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="2.5"/><path d="M8 20h8M12 18v2M7.5 9.5l2.5 2-2.5 2M12.5 13.5h4"/></svg>',
  };

  const HERO_PROFILES = {
    ads: { proxy: 'SOCKS5 · US-East', tz: 'America/New_York', fp: 'Locked · Coherent', sync: 'E2E Encrypted v2' },
    store: { proxy: 'HTTP · UK-London', tz: 'Europe/London', fp: 'Locked · Coherent', sync: 'Synced · 42 Cookies' },
    work: { proxy: 'SOCKS5 · DE-Frankfurt', tz: 'Europe/Berlin', fp: 'Locked · Coherent', sync: 'E2E Encrypted v2' },
  };

  let currentLang = localStorage.getItem('priva_landing_lang') === 'en' ? 'en' : 'ar';
  let latestDownloads = null;
  let loadFailed = false;

  function detectUserPlatform() {
    const ua = (navigator.userAgent || '').toLowerCase();
    if (ua.includes('android')) return 'android';
    if (ua.includes('windows')) return 'windows';
    if (ua.includes('linux')) return 'linux';
    return null;
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c]));
  }

  function isSafeHttps(url) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' && Boolean(parsed.hostname) && !parsed.username && !parsed.password;
    } catch {
      return false;
    }
  }

  function applyLanguage() {
    const dict = I18N[currentLang];
    document.documentElement.lang = currentLang;
    document.documentElement.dir = currentLang === 'ar' ? 'rtl' : 'ltr';
    document.getElementById('langToggle').textContent = currentLang === 'ar' ? 'EN' : 'عربي';
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (!dict[key]) return;
      if (key === 'heroTitle') {
        el.innerHTML = dict[key];
      } else {
        el.textContent = dict[key];
      }
    });
    renderDownloads();
  }

  function renderDownloads() {
    const grid = document.getElementById('downloadsGrid');
    const status = document.getElementById('downloadsStatus');
    const dict = I18N[currentLang];

    if (loadFailed) {
      grid.innerHTML = '';
      status.textContent = dict.loadError;
      status.classList.remove('hidden');
      return;
    }

    if (!latestDownloads) return;

    const detected = detectUserPlatform();
    const order = ['android', 'windows', 'linux'];
    const enabledKeys = order.filter((k) => {
      const item = latestDownloads[k];
      return item && item.enabled === true && isSafeHttps(item.downloadUrl);
    });

    if (!enabledKeys.length) {
      grid.innerHTML = '';
      status.textContent = dict.noDownloads;
      status.classList.remove('hidden');
      return;
    }

    status.classList.add('hidden');
    grid.innerHTML = enabledKeys.map((key) => {
      const item = latestDownloads[key];
      const recommended = detected === key;
      const metaChips = [
        item.versionLabel ? `<span class="meta-chip">${esc(item.versionLabel)}</span>` : '',
        item.fileSize ? `<span class="meta-chip">${esc(item.fileSize)}</span>` : '',
      ].filter(Boolean).join('');

      return `<article class="dl-card ${recommended ? 'recommended' : ''}">
        ${recommended ? `<span class="dl-rec-badge">${esc(dict.recBadge)}</span>` : ''}
        <div class="dl-icon">${ICONS[key]}</div>
        <div>
          <h3 class="dl-title">${esc(dict.platformTitles[key])}</h3>
        </div>
        ${metaChips ? `<div class="dl-meta">${metaChips}</div>` : ''}
        <p class="dl-notes">${esc(item.notes || dict.platformSubs[key])}</p>
        <a class="btn-primary dl-btn shimmer-btn" href="${esc(item.downloadUrl)}" rel="noopener noreferrer">
          <span>${esc(dict.dlDirect)}</span>
        </a>
      </article>`;
    }).join('');
  }

  async function fetchDownloads() {
    try {
      const res = await fetch(`${API_BASE}/app/downloads`, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const payload = await res.json();
      latestDownloads = (payload && payload.data && payload.data.platforms) || {};
      loadFailed = false;
    } catch {
      loadFailed = true;
    }
    renderDownloads();
  }

  function initHeroSwitcher() {
    const container = document.getElementById('heroProfiles');
    if (!container) return;
    container.querySelectorAll('.profile-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        container.querySelectorAll('.profile-pill').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const profile = HERO_PROFILES[btn.dataset.profile] || HERO_PROFILES.ads;
        document.getElementById('teleProxyVal').textContent = profile.proxy;
        document.getElementById('teleTzVal').textContent = profile.tz;
        document.getElementById('teleFpVal').textContent = profile.fp;
        document.getElementById('teleSyncVal').textContent = profile.sync;
      });
    });
  }

  function initRevealObserver() {
    const nodes = document.querySelectorAll('.reveal');
    if (!('IntersectionObserver' in window)) {
      nodes.forEach((n) => n.classList.add('visible'));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12 },
    );
    nodes.forEach((n) => observer.observe(n));
  }

  document.getElementById('langToggle').addEventListener('click', () => {
    currentLang = currentLang === 'ar' ? 'en' : 'ar';
    localStorage.setItem('priva_landing_lang', currentLang);
    applyLanguage();
  });

  applyLanguage();
  initHeroSwitcher();
  initRevealObserver();
  fetchDownloads();
})();
