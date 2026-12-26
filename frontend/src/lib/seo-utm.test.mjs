import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureUtmFromSearch, currentAttribution, suggestStudentUsername } from './academy.ts';
import { buildCourseJsonLd, buildOrganizationJsonLd } from './seo.ts';

function makeMemoryStore() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

test('captureUtmFromSearch stores UTM and referrer attribution and preserves it across plain internal links', () => {
  const store = makeMemoryStore();
  assert.deepEqual(currentAttribution(store), {
    utmSource: '',
    utmMedium: '',
    utmCampaign: '',
    referrerCode: '',
  });

  const first = captureUtmFromSearch('?utm_source=google&utm_medium=cpc&utm_campaign=rhcsa-jan&ref=ALUMNI7', store);
  assert.deepEqual(first, {
    utmSource: 'google',
    utmMedium: 'cpc',
    utmCampaign: 'rhcsa-jan',
    referrerCode: 'ALUMNI7',
  });

  // Navigating internally to /courses/rhcsa with no query string keeps the visitor's landing attribution.
  const afterInternalNav = captureUtmFromSearch('', store);
  assert.deepEqual(afterInternalNav, first);
  assert.deepEqual(currentAttribution(store), first);

  // Landing on a new campaign updates UTM fields while preserving referrer unless overridden.
  const second = captureUtmFromSearch('?utm_source=instagram&utm_campaign=reels-2027', store);
  assert.deepEqual(second, {
    utmSource: 'instagram',
    utmMedium: '',
    utmCampaign: 'reels-2027',
    referrerCode: 'ALUMNI7',
  });
});

test('suggestStudentUsername produces clean lowercase slugs valid for walk-in admission', () => {
  assert.equal(suggestStudentUsername('Asha Verma', '919881699810'), 'asha.verma');
  assert.equal(suggestStudentUsername('  99 Rahul   Patil! ', '919800012345'), 's.99.rahul.patil');
  assert.equal(suggestStudentUsername('', '919800054321'), 'student4321');
});

test('buildOrganizationJsonLd emits EducationalOrganization with optional contact fields', () => {
  const ld = buildOrganizationJsonLd(
    {
      name: 'Skynet Linux Training Institute',
      tagline: 'Red Hat, Cloud and DevOps training on real labs',
      phone: '+91 98816 99810',
      email: 'admissions@skynetlinux.in',
      address: 'Gangapur Rd, Nashik 422013',
    },
    'https://skynetlinux.in/',
  );
  assert.equal(ld['@context'], 'https://schema.org');
  assert.equal(ld['@type'], 'EducationalOrganization');
  assert.equal(ld.name, 'Skynet Linux Training Institute');
  assert.equal(ld.url, 'https://skynetlinux.in');
  assert.equal(ld.email, 'admissions@skynetlinux.in');
  assert.deepEqual(ld.address, {
    '@type': 'PostalAddress',
    streetAddress: 'Gangapur Rd, Nashik 422013',
    addressCountry: 'IN',
  });
});

test('buildCourseJsonLd emits Course alone when no FAQs exist, and Course + FAQPage @graph when FAQs exist', () => {
  const institute = { name: 'Skynet Linux Training Institute' };
  const baseCourse = {
    id: 1,
    slug: 'rhcsa-ex200',
    name: 'RHCSA (EX200)',
    duration: '8 weeks',
    summary: 'Hands-on Red Hat Enterprise Linux administration.',
    syllabus: '- LVM\n- SELinux',
    modes: 'both',
    trainer_name: 'Kishor Ahire',
    fee: 18000,
    instalments: 2,
    upcomingBatches: [
      {
        id: 'rhcsa-2027-jan',
        comment: '',
        course_id: 1,
        course_name: 'RHCSA (EX200)',
        course_slug: 'rhcsa-ex200',
        starts_on: '2027-01-15',
        ends_on: '2027-03-15',
        timing: 'Mon–Fri 7–9 PM IST',
        mode: 'both',
        capacity: 20,
        trainer: 'Kishor Ahire',
        enrolledCount: 12,
        seatsLeft: 8,
      },
    ],
  };

  const single = buildCourseJsonLd(baseCourse, institute, 'https://skynetlinux.in/courses/rhcsa-ex200');
  assert.equal(single['@context'], 'https://schema.org');
  assert.equal(single['@type'], 'Course');
  assert.equal(single.offers.price, 18000);
  assert.equal(single.offers.priceCurrency, 'INR');
  assert.equal(single.hasCourseInstance[0].startDate, '2027-01-15');

  const withFaq = buildCourseJsonLd(
    {
      ...baseCourse,
      fee: null,
      faq: [
        { q: 'Do I get my own lab VMs?', a: 'Yes, dedicated multi-VM lab pods are included.' },
        { q: '   ', a: '' },
      ],
    },
    institute,
    'https://skynetlinux.in/courses/rhcsa-ex200',
  );
  assert.equal(withFaq['@context'], 'https://schema.org');
  assert.ok(Array.isArray(withFaq['@graph']));
  assert.equal(withFaq['@graph'].length, 2);
  assert.equal(withFaq['@graph'][0]['@type'], 'Course');
  assert.equal(withFaq['@graph'][0].offers, undefined, 'hidden fee is never exposed in JSON-LD');
  assert.equal(withFaq['@graph'][1]['@type'], 'FAQPage');
  assert.equal(withFaq['@graph'][1].mainEntity.length, 1);
  assert.equal(withFaq['@graph'][1].mainEntity[0].name, 'Do I get my own lab VMs?');
});
