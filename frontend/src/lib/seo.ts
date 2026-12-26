import { useEffect } from 'react';
import type { CourseMode, Institute, PublicCourse } from '@/types/proxmox';

const FALLBACK_NAME = 'Exam Lab';

const MODE_SCHEMA: Record<CourseMode, string[]> = {
  online: ['online'],
  offline: ['onsite'],
  both: ['online', 'onsite'],
};

/** Build Schema.org `EducationalOrganization` JSON-LD for the public home / courses page. */
export function buildOrganizationJsonLd(
  institute: Partial<Institute> | null | undefined,
  origin: string,
): Record<string, unknown> {
  const cleanOrigin = String(origin || '').replace(/\/+$/, '');
  const name = institute?.name?.trim() || FALLBACK_NAME;
  const out: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'EducationalOrganization',
    name,
    ...(cleanOrigin ? { url: cleanOrigin } : {}),
  };
  if (institute?.tagline?.trim()) out.description = institute.tagline.trim();
  if (institute?.phone?.trim()) out.telephone = institute.phone.trim();
  if (institute?.email?.trim()) out.email = institute.email.trim();
  if (institute?.address?.trim()) {
    out.address = {
      '@type': 'PostalAddress',
      streetAddress: institute.address.trim(),
      addressCountry: 'IN',
    };
  }
  return out;
}

/**
 * Build Schema.org `Course` JSON-LD, returning an `@graph` combining `Course` + `FAQPage`
 * whenever the course defines one or more non-empty FAQ items.
 */
export function buildCourseJsonLd(
  course: PublicCourse,
  institute: Partial<Institute> | null | undefined,
  url: string,
): Record<string, unknown> {
  const orgName = institute?.name?.trim() || FALLBACK_NAME;
  let origin = '';
  try {
    origin = new URL(url).origin;
  } catch {
    origin = '';
  }

  const courseTrainer = (course.trainerName ?? course.trainer_name ?? '').trim();
  const batches = course.upcomingBatches ?? [];
  const instances =
    batches.length > 0
      ? batches.map((b) => {
          const trainer = (b.trainer || courseTrainer).trim();
          return {
            '@type': 'CourseInstance',
            courseMode: MODE_SCHEMA[b.mode] ?? MODE_SCHEMA.both,
            ...(b.starts_on ? { startDate: b.starts_on } : {}),
            ...(b.ends_on ? { endDate: b.ends_on } : {}),
            ...(trainer ? { instructor: { '@type': 'Person', name: trainer } } : {}),
          };
        })
      : [
          {
            '@type': 'CourseInstance',
            courseMode: MODE_SCHEMA[course.modes] ?? MODE_SCHEMA.both,
            ...(course.duration ? { courseWorkload: course.duration } : {}),
            ...(courseTrainer ? { instructor: { '@type': 'Person', name: courseTrainer } } : {}),
          },
        ];

  const courseNode: Record<string, unknown> = {
    '@type': 'Course',
    name: course.name,
    description: course.summary?.trim() || `${course.name} hands-on training with real lab machines.`,
    url,
    provider: {
      '@type': 'EducationalOrganization',
      name: orgName,
      ...(origin ? { sameAs: origin } : {}),
    },
    hasCourseInstance: instances,
  };

  if (course.fee !== null && course.fee !== undefined) {
    courseNode.offers = {
      '@type': 'Offer',
      price: course.fee,
      priceCurrency: 'INR',
      availability: 'https://schema.org/InStock',
      url,
    };
  }

  const validFaq = (course.faq ?? []).filter((item) => item?.q?.trim() && item?.a?.trim());
  if (validFaq.length === 0) {
    return {
      '@context': 'https://schema.org',
      ...courseNode,
    };
  }

  const faqNode = {
    '@type': 'FAQPage',
    mainEntity: validFaq.map((item) => ({
      '@type': 'Question',
      name: item.q.trim(),
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.a.trim(),
      },
    })),
  };

  return {
    '@context': 'https://schema.org',
    '@graph': [courseNode, faqNode],
  };
}

export interface SeoMetaOptions {
  title: string;
  description?: string;
  canonicalPath?: string;
  noindex?: boolean;
  jsonLd?: Record<string, unknown> | null;
}

function upsertMeta(attr: 'name' | 'property', key: string, content: string): () => void {
  const selector = `meta[${attr}="${key}"]`;
  const existing = document.head.querySelector<HTMLMetaElement>(selector);
  if (existing) {
    const prev = existing.getAttribute('content');
    existing.setAttribute('content', content);
    return () => {
      if (prev === null) existing.removeAttribute('content');
      else existing.setAttribute('content', prev);
    };
  }
  const el = document.createElement('meta');
  el.setAttribute(attr, key);
  el.setAttribute('content', content);
  document.head.appendChild(el);
  return () => el.remove();
}

/**
 * Manage `<title>`, description & OpenGraph tags, `<link rel="canonical">`,
 * `<meta name="robots">` (cleaned up on unmount), and a single `data-skynet-jsonld` script tag.
 */
export function useSeoMeta({ title, description, canonicalPath, noindex, jsonLd }: SeoMetaOptions): void {
  const jsonText = jsonLd ? JSON.stringify(jsonLd) : '';

  useEffect(() => {
    const cleanups: (() => void)[] = [];
    const prevTitle = document.title;
    document.title = title;
    cleanups.push(() => {
      document.title = prevTitle;
    });

    cleanups.push(upsertMeta('property', 'og:title', title));

    if (description) {
      cleanups.push(upsertMeta('name', 'description', description));
      cleanups.push(upsertMeta('property', 'og:description', description));
    }

    if (canonicalPath) {
      const normalized = canonicalPath.startsWith('/') ? canonicalPath : `/${canonicalPath}`;
      const href = `${window.location.origin}${normalized}`;
      const existingLink = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
      if (existingLink) {
        const prevHref = existingLink.getAttribute('href');
        existingLink.setAttribute('href', href);
        cleanups.push(() => {
          if (prevHref === null) existingLink.remove();
          else existingLink.setAttribute('href', prevHref);
        });
      } else {
        const link = document.createElement('link');
        link.setAttribute('rel', 'canonical');
        link.setAttribute('href', href);
        document.head.appendChild(link);
        cleanups.push(() => link.remove());
      }
    }

    if (noindex) {
      const existingRobots = document.head.querySelector<HTMLMetaElement>('meta[name="robots"]');
      if (existingRobots) {
        const prevRobots = existingRobots.getAttribute('content');
        existingRobots.setAttribute('content', 'noindex, nofollow');
        cleanups.push(() => {
          if (prevRobots === null) existingRobots.remove();
          else existingRobots.setAttribute('content', prevRobots);
        });
      } else {
        const robots = document.createElement('meta');
        robots.setAttribute('name', 'robots');
        robots.setAttribute('content', 'noindex, nofollow');
        document.head.appendChild(robots);
        cleanups.push(() => robots.remove());
      }
    }

    if (jsonText) {
      let script = document.head.querySelector<HTMLScriptElement>('script[type="application/ld+json"][data-skynet-jsonld]');
      const created = !script;
      if (!script) {
        script = document.createElement('script');
        script.type = 'application/ld+json';
        script.setAttribute('data-skynet-jsonld', 'true');
        document.head.appendChild(script);
      }
      script.textContent = jsonText;
      const managed = script;
      cleanups.push(() => {
        if (created) managed.remove();
        else managed.textContent = '';
      });
    }

    return () => {
      for (let i = cleanups.length - 1; i >= 0; i--) {
        cleanups[i]();
      }
    };
  }, [title, description, canonicalPath, noindex, jsonText]);
}
