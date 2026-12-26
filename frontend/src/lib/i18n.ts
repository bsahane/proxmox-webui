import { useCallback, useEffect, useState } from 'react';
import type { StorageLike } from './offline-notes.ts';

export const PUBLIC_LOCALES = ['en', 'hi', 'mr'] as const;
export type PublicLocale = (typeof PUBLIC_LOCALES)[number];

export const PUBLIC_LOCALE_STORAGE_KEY = 'skynet_lang';
export const PUBLIC_LOCALE_EVENT = 'skynet:locale-change';

export const PUBLIC_LOCALE_LABELS: Record<PublicLocale, string> = {
  en: 'EN',
  hi: 'हिंदी',
  mr: 'मराठी',
};

export const PUBLIC_LOCALE_NAMES: Record<PublicLocale, string> = {
  en: 'English',
  hi: 'हिंदी (Hindi)',
  mr: 'मराठी (Marathi)',
};

const EN_STRINGS = {
  // Navigation & Footer
  courses: 'Courses',
  corporate: 'Corporate',
  verifyCertificate: 'Verify a certificate',
  verifyShort: 'Verify',
  studentSignIn: 'Student sign-in',
  signInShort: 'Sign in',
  myLab: 'My lab',
  myAccount: 'My account',
  adminNav: 'Admin',
  privacyNotice: 'Privacy & DPDP notice',
  languageLabel: 'Language',

  // Hero & Trust Signals
  authorizedExamCentre: 'Authorised Red Hat Certification Exam Centre',
  defaultHeroHeading: 'Hands-on Linux, Cloud & DevOps Courses',
  defaultHeroTagline:
    'Hands-on training on real multi-VM lab machines, from your first Linux command to the official certification exam.',
  exploreCourses: 'Explore courses',
  freeDemoClasses: 'Free demo classes',
  corporateTraining: 'Corporate training',
  verifiedCertificates: 'Verified certificates issued',
  verifiedCertificatesDetail: 'Publicly verifiable at /verify',
  officialPassRate: 'Official Red Hat pass rate',
  officialPassRateDetail: 'Across centre exam sittings',
  placementsAndOffers: 'Placements & offers',
  placementsAndOffersDetail: 'Offers recorded on our placement board',

  // Batches & Demos
  upcomingBatches: 'Upcoming batches',
  upcomingBatchesSub: 'Live batch start dates and available seats.',
  startsOn: 'Starts {date}',
  datesAnnouncingSoon: 'Dates announcing soon',
  seatsLeft: '{n} seats left',
  batchFullWaitlist: 'Full — waitlist',
  openSeats: 'Open',
  reserveSeat: 'Reserve my seat',
  bookFreeDemo: 'Book free demo',
  allSeatsBooked: 'All seats booked',
  freeLiveDemoHeading: 'Free live demo classes',
  freeLiveDemoSub: 'Attend a live lab session with our trainer before you enrol. Times are in IST.',
  freeDemoSessions: 'Free demo sessions',
  demoModalTitle: 'Book free demo: {title}',
  confirmDemoBooking: 'Your seat is reserved, {name}',
  demoBookedBody:
    'We’ve booked you for {title} on {date} ({time} IST) and will send joining details to {phone}.',
  done: 'Done',
  cancel: 'Cancel',

  // Course Cards & Detail
  viewSyllabusAndBatches: 'View syllabus & batches',
  enquire: 'Enquire',
  enquireAboutCourse: 'Enquire about this course',
  whatYouWillLearn: 'What you’ll learn',
  courseSyllabus: 'Course syllabus',
  nextBatchPrefix: 'Next batch: {date}',
  trainerPrefix: 'Trainer: {name}',
  upToInstalments: 'in up to {n} instalments',
  frequentlyAskedQuestions: 'Frequently asked questions',
  downloadBrochure: 'Download brochure',
  trainersHeading: 'Learn from certified practitioners',
  studentStoriesHeading: 'Student outcomes',
  whatStudentsSay: 'What students say',
  verifiedCertificateBadge: 'Verified certificate',
  backToAllCourses: 'Back to all courses',
  loadingCourses: 'Loading courses…',
  loadingSyllabus: 'Loading syllabus…',
  emptyCoursesNotice:
    'Our course list is being updated. Send us an enquiry and we’ll tell you what’s starting next.',
  modeOnlineOnly: 'Online',
  modeOfflineOnly: 'In person',
  modeBoth: 'In person or online',

  // Enquiry & Corporate Forms
  askAboutCourse: 'Ask about a course',
  askAboutNamedCourse: 'Ask about {course}',
  enquirySubtext: 'Batch timings, fees, a free demo class: leave your number and we’ll call you.',
  yourName: 'Your name',
  mobileNumber: 'Mobile number',
  mobileWhatsapp: 'Mobile number (WhatsApp)',
  emailOptional: 'Email (optional)',
  workEmail: 'Work email',
  courseLabel: 'Course',
  notSureYet: 'Not sure yet',
  modePreference: 'I’d prefer',
  modeEither: 'Either',
  modeClassroom: 'Classroom',
  modeOnline: 'Online',
  anythingElse: 'Anything else (optional)',
  anythingElsePlaceholder: 'Weekend batch? Already working in IT?',
  dpdpConsentPrefix: 'I agree to be contacted by phone or WhatsApp about this enquiry (see our ',
  dpdpPrivacyLink: 'Privacy & AI Desk notice',
  dpdpConsentSuffix: ').',
  sendEnquiry: 'Send enquiry',
  sending: 'Sending…',
  sendAnother: 'Send another',
  thankYouTitle: 'Thank you, {name}',
  thankYouBody:
    'We’ve got your enquiry and will call you on {phone} soon, usually the same working day.',
  thankYouBodyCourse:
    'We’ve got your enquiry about {course} and will call you on {phone} soon, usually the same working day.',
  callNow: 'Call',
  whatsappUs: 'WhatsApp',
  corporateBadge: 'Corporate & Enterprise Upskilling',
  corporateHeading: 'Hands-on Linux, OpenShift, Ansible & Cloud training for engineering teams',
  corporateSubtext:
    'Upskill SRE, platform, infrastructure, and DevOps cohorts on dedicated multi-VM lab pods — zero local laptop setup, real troubleshooting scenarios, and live progress reports for L&D and engineering managers.',
  requestProposal: 'Request a training proposal',
  requestProposalSub: 'Tell us your team size and target stack for a custom syllabus and quote.',
  companyName: 'Company / organisation',
  teamSize: 'Team size',
  deliveryMode: 'Delivery mode',
  modeFlexibleHybrid: 'Flexible / Hybrid',
  modeLiveOnline: 'Live Online',
  modeOnsiteClassroom: 'Onsite / Classroom',
  trainingGoals: 'Training goals & technologies',
  sendProposalRequest: 'Request training proposal',
  proposalReceivedTitle: 'Proposal request received',
  proposalReceivedBody:
    'Thank you, {name}. Our corporate training coordinator will reach out to {company} on {phone} with a tailored curriculum and schedule proposal.',
  submitAnotherRequest: 'Submit another request',
} as const;

export type PublicTranslationKey = keyof typeof EN_STRINGS;

const HI_STRINGS: Record<PublicTranslationKey, string> = {
  // Navigation & Footer
  courses: 'कोर्सेस',
  corporate: 'कॉर्पोरेट',
  verifyCertificate: 'सर्टिफिकेट सत्यापित करें',
  verifyShort: 'सत्यापन',
  studentSignIn: 'स्टूडेंट लॉगिन',
  signInShort: 'लॉगिन',
  myLab: 'मेरी लैब',
  myAccount: 'मेरा अकाउंट',
  adminNav: 'एडमिन',
  privacyNotice: 'गोपनीयता व DPDP सूचना',
  languageLabel: 'भाषा',

  // Hero & Trust Signals
  authorizedExamCentre: 'अधिकृत Red Hat सर्टिफिकेशन परीक्षा केंद्र',
  defaultHeroHeading: 'प्रैक्टिकल Linux, Cloud और DevOps कोर्सेस',
  defaultHeroTagline:
    'असली मल्टी-VM लैब मशीनों पर प्रैक्टिकल ट्रेनिंग — पहली Linux कमांड से लेकर आधिकारिक सर्टिफिकेशन परीक्षा तक।',
  exploreCourses: 'कोर्सेस देखें',
  freeDemoClasses: 'मुफ़्त डेमो क्लास',
  corporateTraining: 'कॉर्पोरेट ट्रेनिंग',
  verifiedCertificates: 'सत्यापित सर्टिफिकेट जारी',
  verifiedCertificatesDetail: '/verify पर ऑनलाइन सत्यापन उपलब्ध',
  officialPassRate: 'आधिकारिक Red Hat पास दर',
  officialPassRateDetail: 'हमारे परीक्षा केंद्र के परिणामों के आधार पर',
  placementsAndOffers: 'प्लेसमेंट और जॉब ऑफ़र',
  placementsAndOffersDetail: 'हमारे प्लेसमेंट बोर्ड पर दर्ज ऑफ़र',

  // Batches & Demos
  upcomingBatches: 'आगामी बैच',
  upcomingBatchesSub: 'नई बैच शुरू होने की तारीख़ें और उपलब्ध सीटें।',
  startsOn: '{date} से शुरू',
  datesAnnouncingSoon: 'तारीख़ जल्द घोषित होगी',
  seatsLeft: '{n} सीटें उपलब्ध',
  batchFullWaitlist: 'सीटें पूर्ण — वेटलिस्ट',
  openSeats: 'प्रवेश चालू',
  reserveSeat: 'मेरी सीट बुक करें',
  bookFreeDemo: 'मुफ़्त डेमो बुक करें',
  allSeatsBooked: 'सभी सीटें बुक हो चुकी हैं',
  freeLiveDemoHeading: 'मुफ़्त लाइव डेमो क्लास',
  freeLiveDemoSub: 'एडमिशन से पहले हमारे ट्रेनर के साथ लाइव लैब सेशन से जुड़ें। समय IST में है।',
  freeDemoSessions: 'मुफ़्त डेमो सेशन',
  demoModalTitle: 'मुफ़्त डेमो बुक करें: {title}',
  confirmDemoBooking: '{name}, आपकी सीट बुक हो गई है',
  demoBookedBody:
    'हमने {date} ({time} IST) को {title} के लिए आपकी सीट बुक कर ली है। क्लास से जुड़ने की जानकारी {phone} पर भेजी जाएगी।',
  done: 'ठीक है',
  cancel: 'रद्द करें',

  // Course Cards & Detail
  viewSyllabusAndBatches: 'सिलेबस और बैच देखें',
  enquire: 'पूछताछ करें',
  enquireAboutCourse: 'इस कोर्स के बारे में पूछें',
  whatYouWillLearn: 'आप क्या सीखेंगे',
  courseSyllabus: 'कोर्स सिलेबस',
  nextBatchPrefix: 'अगली बैच: {date}',
  trainerPrefix: 'ट्रेनर: {name}',
  upToInstalments: '{n} आसान किस्तों में',
  frequentlyAskedQuestions: 'अक्सर पूछे जाने वाले सवाल',
  downloadBrochure: 'ब्रोशर डाउनलोड करें',
  trainersHeading: 'प्रमाणित इंडस्ट्री एक्सपर्ट्स से सीखें',
  studentStoriesHeading: 'हमारे छात्रों की सफलता',
  whatStudentsSay: 'छात्रों के अनुभव',
  verifiedCertificateBadge: 'सत्यापित सर्टिफिकेट',
  backToAllCourses: 'सभी कोर्सेस पर वापस जाएं',
  loadingCourses: 'कोर्सेस लोड हो रहे हैं…',
  loadingSyllabus: 'सिलेबस लोड हो रहा है…',
  emptyCoursesNotice:
    'कोर्स की सूची अपडेट की जा रही है। कृपया अपनी जानकारी भेजें, हम अगली बैच के बारे में बताएंगे।',
  modeOnlineOnly: 'ऑनलाइन',
  modeOfflineOnly: 'क्लासरूम',
  modeBoth: 'क्लासरूम या ऑनलाइन',

  // Enquiry & Corporate Forms
  askAboutCourse: 'कोर्स के बारे में पूछें',
  askAboutNamedCourse: '{course} के बारे में पूछें',
  enquirySubtext: 'बैच का समय, फ़ीस या मुफ़्त डेमो क्लास — अपना नंबर छोड़ें, हम आपको कॉल करेंगे।',
  yourName: 'आपका नाम',
  mobileNumber: 'मोबाइल नंबर',
  mobileWhatsapp: 'मोबाइल नंबर (WhatsApp)',
  emailOptional: 'ईमेल (वैकल्पिक)',
  workEmail: 'ऑफ़िस ईमेल',
  courseLabel: 'कोर्स',
  notSureYet: 'अभी तय नहीं है',
  modePreference: 'पसंदीदा माध्यम',
  modeEither: 'कोई भी',
  modeClassroom: 'क्लासरूम',
  modeOnline: 'ऑनलाइन',
  anythingElse: 'कुछ और पूछना चाहते हैं? (वैकल्पिक)',
  anythingElsePlaceholder: 'वीकेंड बैच चाहिए? क्या आप पहले से IT में काम करते हैं?',
  dpdpConsentPrefix: 'इस पूछताछ के लिए फ़ोन या WhatsApp पर संपर्क किए जाने से मैं सहमत हूँ (हमारी ',
  dpdpPrivacyLink: 'गोपनीयता व AI डेस्क सूचना',
  dpdpConsentSuffix: ' देखें)।',
  sendEnquiry: 'पूछताछ भेजें',
  sending: 'भेजा जा रहा है…',
  sendAnother: 'एक और पूछताछ भेजें',
  thankYouTitle: 'धन्यवाद, {name}',
  thankYouBody:
    'हमें आपकी पूछताछ मिल गई है। हम जल्द ही {phone} पर कॉल करेंगे, आमतौर पर उसी कार्यदिवस में।',
  thankYouBodyCourse:
    'हमें {course} के बारे में आपकी पूछताछ मिल गई है। हम जल्द ही {phone} पर आपसे संपर्क करेंगे।',
  callNow: 'कॉल करें',
  whatsappUs: 'WhatsApp',
  corporateBadge: 'कॉर्पोरेट व एंटरप्राइज़ ट्रेनिंग',
  corporateHeading: 'इंजीनियरिंग टीमों के लिए प्रैक्टिकल Linux, OpenShift, Ansible और Cloud ट्रेनिंग',
  corporateSubtext:
    'समर्पित मल्टी-VM लैब पॉड्स पर अपनी SRE, प्लेटफ़ॉर्म और DevOps टीम को ट्रेन करें — बिना लैपटॉप सेटअप के, असली ट्रबलशूटिंग और लाइव HR/L&D प्रोग्रेस रिपोर्ट के साथ।',
  requestProposal: 'ट्रेनिंग प्रस्ताव मँगाएं',
  requestProposalSub: 'कस्टम सिलेबस और कोटेशन के लिए अपनी टीम का आकार और टेक्नोलॉजी बताएं।',
  companyName: 'कंपनी / संस्था का नाम',
  teamSize: 'टीम का आकार',
  deliveryMode: 'ट्रेनिंग का माध्यम',
  modeFlexibleHybrid: 'फ़्लेक्सिबल / हाइब्रिड',
  modeLiveOnline: 'लाइव ऑनलाइन',
  modeOnsiteClassroom: 'ऑनसाइट / क्लासरूम',
  trainingGoals: 'ट्रेनिंग के लक्ष्य और टेक्नोलॉजी',
  sendProposalRequest: 'प्रस्ताव का अनुरोध भेजें',
  proposalReceivedTitle: 'प्रस्ताव का अनुरोध प्राप्त हुआ',
  proposalReceivedBody:
    'धन्यवाद, {name}। हमारे कॉर्पोरेट ट्रेनिंग समन्वयक जल्द ही {company} के लिए कस्टम सिलेबस और शेड्यूल के साथ {phone} पर संपर्क करेंगे।',
  submitAnotherRequest: 'एक और अनुरोध भेजें',
};

const MR_STRINGS: Record<PublicTranslationKey, string> = {
  // Navigation & Footer
  courses: 'कोर्सेस',
  corporate: 'कॉर्पोरेट',
  verifyCertificate: 'सर्टिफिकेट पडताळा',
  verifyShort: 'पडताळणी',
  studentSignIn: 'विद्यार्थी लॉगिन',
  signInShort: 'लॉगिन',
  myLab: 'माझी लॅब',
  myAccount: 'माझे खाते',
  adminNav: 'ॲडमिन',
  privacyNotice: 'गोपनीयता आणि DPDP सूचना',
  languageLabel: 'भाषा',

  // Hero & Trust Signals
  authorizedExamCentre: 'अधिकृत Red Hat सर्टिफिकेशन परीक्षा केंद्र',
  defaultHeroHeading: 'प्रॅक्टिकल Linux, Cloud आणि DevOps कोर्सेस',
  defaultHeroTagline:
    'खऱ्या मल्टी-VM लॅब मशीन्सवर प्रात्यक्षिक प्रशिक्षण — पहिल्या Linux कमांडपासून अधिकृत सर्टिफिकेशन परीक्षेपर्यंत.',
  exploreCourses: 'कोर्सेस पहा',
  freeDemoClasses: 'मोफत डेमो क्लास',
  corporateTraining: 'कॉर्पोरेट प्रशिक्षण',
  verifiedCertificates: 'पडताळणी केलेली प्रमाणपत्रे',
  verifiedCertificatesDetail: '/verify वर ऑनलाइन पडताळणी उपलब्ध',
  officialPassRate: 'अधिकृत Red Hat उत्तीर्णता दर',
  officialPassRateDetail: 'आमच्या परीक्षा केंद्रातील निकालांनुसार',
  placementsAndOffers: 'प्लेसमेंट आणि जॉब ऑफर्स',
  placementsAndOffersDetail: 'आमच्या प्लेसमेंट बोर्डवर नोंदवलेले ऑफर्स',

  // Batches & Demos
  upcomingBatches: 'येणाऱ्या बॅचेस',
  upcomingBatchesSub: 'नवीन बॅच सुरू होण्याच्या तारखा आणि उपलब्ध जागा.',
  startsOn: '{date} पासून सुरू',
  datesAnnouncingSoon: 'तारखा लवकरच जाहीर होतील',
  seatsLeft: '{n} जागा शिल्लक',
  batchFullWaitlist: 'बॅच पूर्ण — प्रतीक्षा यादी',
  openSeats: 'प्रवेश सुरू',
  reserveSeat: 'माझी जागा राखीव करा',
  bookFreeDemo: 'मोफत डेमो बुक करा',
  allSeatsBooked: 'सर्व जागा बुक झाल्या आहेत',
  freeLiveDemoHeading: 'मोफत लाइव्ह डेमो क्लास',
  freeLiveDemoSub: 'प्रवेश घेण्यापूर्वी आमच्या प्रशिक्षकांसोबत लाइव्ह लॅब सेशन अनुभवा. वेळ IST नुसार.',
  freeDemoSessions: 'मोफत डेमो सेशन्स',
  demoModalTitle: 'मोफत डेमो बुक करा: {title}',
  confirmDemoBooking: '{name}, तुमची जागा राखीव झाली आहे',
  demoBookedBody:
    '{date} ({time} IST) रोजी {title} साठी तुमची नोंदणी झाली आहे. क्लासमध्ये सहभागी होण्याचा तपशील {phone} वर पाठवला जाईल.',
  done: 'ठीक आहे',
  cancel: 'रद्द करा',

  // Course Cards & Detail
  viewSyllabusAndBatches: 'अभ्यासक्रम आणि बॅचेस पहा',
  enquire: 'चौकशी करा',
  enquireAboutCourse: 'या कोर्सबद्दल चौकशी करा',
  whatYouWillLearn: 'तुम्ही काय शिकाल',
  courseSyllabus: 'कोर्स अभ्यासक्रम',
  nextBatchPrefix: 'पुढील बॅच: {date}',
  trainerPrefix: 'प्रशिक्षक: {name}',
  upToInstalments: '{n} सोप्या हप्त्यांमध्ये',
  frequentlyAskedQuestions: 'नेहमी विचारले जाणारे प्रश्न',
  downloadBrochure: 'माहितीपत्रक डाउनलोड करा',
  trainersHeading: 'प्रमाणित तज्ज्ञांकडून शिका',
  studentStoriesHeading: 'विद्यार्थ्यांचे यश',
  whatStudentsSay: 'विद्यार्थ्यांचे अभिप्राय',
  verifiedCertificateBadge: 'पडताळणी केलेले प्रमाणपत्र',
  backToAllCourses: 'सर्व कोर्सेसकडे परत जा',
  loadingCourses: 'कोर्सेस लोड होत आहेत…',
  loadingSyllabus: 'अभ्यासक्रम लोड होत आहे…',
  emptyCoursesNotice:
    'कोर्सेसची यादी अपडेट होत आहे. कृपया चौकशी फॉर्म भरा, आम्ही पुढील बॅचची माहिती कळवू.',
  modeOnlineOnly: 'ऑनलाइन',
  modeOfflineOnly: 'क्लासरूम',
  modeBoth: 'क्लासरूम किंवा ऑनलाइन',

  // Enquiry & Corporate Forms
  askAboutCourse: 'कोर्सबद्दल माहिती विचारा',
  askAboutNamedCourse: '{course} बद्दल माहिती विचारा',
  enquirySubtext: 'बॅचची वेळ, फी किंवा मोफत डेमो क्लास — तुमचा नंबर द्या, आम्ही तुम्हाला कॉल करू.',
  yourName: 'तुमचे नाव',
  mobileNumber: 'मोबाईल नंबर',
  mobileWhatsapp: 'मोबाईल नंबर (WhatsApp)',
  emailOptional: 'ईमेल (ऐच्छिक)',
  workEmail: 'ऑफिस ईमेल',
  courseLabel: 'कोर्स',
  notSureYet: 'अजून ठरवलेले नाही',
  modePreference: 'प्रशिक्षणाचा पसंतीचा प्रकार',
  modeEither: 'कोणतेही चालेल',
  modeClassroom: 'क्लासरूम',
  modeOnline: 'ऑनलाइन',
  anythingElse: 'आणखी काही सांगायचे आहे का? (ऐच्छिक)',
  anythingElsePlaceholder: 'वीकेंड बॅच हवी आहे का? तुम्ही सध्या IT क्षेत्रात काम करता का?',
  dpdpConsentPrefix: 'या चौकशीसाठी मला फोन किंवा WhatsApp द्वारे संपर्क करण्यास माझी संमती आहे (आमची ',
  dpdpPrivacyLink: 'गोपनीयता आणि AI डेस्क सूचना',
  dpdpConsentSuffix: ' पहा).',
  sendEnquiry: 'चौकशी पाठवा',
  sending: 'पाठवत आहे…',
  sendAnother: 'आणखी एक चौकशी पाठवा',
  thankYouTitle: 'धन्यवाद, {name}',
  thankYouBody:
    'तुमची चौकशी आम्हाला मिळाली आहे. आम्ही लवकरच {phone} वर संपर्क करू, सहसा त्याच कामकाजाच्या दिवशी.',
  thankYouBodyCourse:
    'आम्हाला {course} बद्दल तुमची चौकशी मिळाली आहे. आम्ही लवकरच {phone} वर तुमच्याशी संपर्क करू.',
  callNow: 'कॉल करा',
  whatsappUs: 'WhatsApp',
  corporateBadge: 'कॉर्पोरेट आणि एंटरप्राइझ प्रशिक्षण',
  corporateHeading: 'इंजिनिअरिंग टीम्ससाठी प्रॅक्टिकल Linux, OpenShift, Ansible आणि Cloud प्रशिक्षण',
  corporateSubtext:
    'समर्पित मल्टी-VM लॅब पॉड्सवर तुमच्या SRE, प्लॅटफॉर्म आणि DevOps टीमला प्रशिक्षित करा — लॅपटॉप सेटअपशिवाय, प्रत्यक्ष ट्रबलशूटिंग आणि लाइव्ह HR/L&D प्रगती अहवालांसह.',
  requestProposal: 'प्रशिक्षण प्रस्ताव मागवा',
  requestProposalSub: 'कस्टम अभ्यासक्रम आणि कोटेशनसाठी तुमच्या टीमचा आकार आणि तंत्रज्ञान सांगा.',
  companyName: 'कंपनी / संस्थेचे नाव',
  teamSize: 'टीमचा आकार',
  deliveryMode: 'प्रशिक्षणाचे माध्यम',
  modeFlexibleHybrid: 'लवचिक / हायब्रिड',
  modeLiveOnline: 'लाइव्ह ऑनलाइन',
  modeOnsiteClassroom: 'ऑनसाइट / क्लासरूम',
  trainingGoals: 'प्रशिक्षणाची उद्दिष्टे आणि तंत्रज्ञान',
  sendProposalRequest: 'प्रस्ताव विनंती पाठवा',
  proposalReceivedTitle: 'प्रस्तावाची विनंती मिळाली आहे',
  proposalReceivedBody:
    'धन्यवाद, {name}. आमचे कॉर्पोरेट प्रशिक्षण समन्वयक {company} साठी योग्य अभ्यासक्रम आणि वेळापत्रकासह {phone} वर लवकरच संपर्क साधतील.',
  submitAnotherRequest: 'आणखी एक विनंती पाठवा',
};

export const PUBLIC_DICTIONARY: Record<PublicLocale, Record<PublicTranslationKey, string>> = {
  en: EN_STRINGS,
  hi: HI_STRINGS,
  mr: MR_STRINGS,
};

export function isPublicLocale(value: unknown): value is PublicLocale {
  return value === 'en' || value === 'hi' || value === 'mr';
}

export function normalizePublicLocale(value: unknown): PublicLocale {
  if (typeof value === 'string') {
    const clean = value.trim().toLowerCase().split('-')[0];
    if (isPublicLocale(clean)) return clean;
  }
  return 'en';
}

export type InterpolationVars = Record<string, string | number | null | undefined>;

/**
 * Look up a public UI string in `locale` (falling back to English `en`) and replace `{token}` placeholders.
 */
export function tPublic(
  locale: PublicLocale | string | null | undefined,
  key: PublicTranslationKey,
  vars?: InterpolationVars,
): string {
  const resolved = normalizePublicLocale(locale);
  const table = PUBLIC_DICTIONARY[resolved] ?? PUBLIC_DICTIONARY.en;
  const raw = table[key] || PUBLIC_DICTIONARY.en[key] || String(key);
  if (!vars) return raw;
  return raw.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, token: string) => {
    if (Object.prototype.hasOwnProperty.call(vars, token)) {
      const val = vars[token];
      if (val !== null && val !== undefined) return String(val);
    }
    return match;
  });
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readPublicLocale(storage: StorageLike | null = defaultStorage()): PublicLocale {
  try {
    const saved = storage?.getItem(PUBLIC_LOCALE_STORAGE_KEY);
    if (saved) return normalizePublicLocale(saved);
  } catch {
    /* ignore storage errors */
  }
  return 'en';
}

export function writePublicLocale(
  next: PublicLocale,
  storage: StorageLike | null = defaultStorage(),
): PublicLocale {
  const valid = normalizePublicLocale(next);
  try {
    storage?.setItem(PUBLIC_LOCALE_STORAGE_KEY, valid);
  } catch {
    /* ignore storage errors */
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = valid;
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent<PublicLocale>(PUBLIC_LOCALE_EVENT, { detail: valid }));
  }
  return valid;
}

/**
 * Lightweight React hook synced across all mounted public components via `localStorage` (`skynet_lang`),
 * a custom window event, and `document.documentElement.lang`.
 */
export function usePublicLocale(): [PublicLocale, (next: PublicLocale) => void] {
  const [locale, setLocaleState] = useState<PublicLocale>(() => readPublicLocale());

  useEffect(() => {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const onCustom = (event: Event) => {
      const detail = (event as CustomEvent<PublicLocale>).detail;
      setLocaleState(detail ? normalizePublicLocale(detail) : readPublicLocale());
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === PUBLIC_LOCALE_STORAGE_KEY) {
        setLocaleState(normalizePublicLocale(event.newValue));
      }
    };

    window.addEventListener(PUBLIC_LOCALE_EVENT, onCustom);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(PUBLIC_LOCALE_EVENT, onCustom);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setLocale = useCallback((next: PublicLocale) => {
    const valid = writePublicLocale(next);
    setLocaleState(valid);
  }, []);

  return [locale, setLocale];
}
