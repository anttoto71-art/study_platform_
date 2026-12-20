import {useEffect} from 'react';

interface SEOOptions {
  title: string;
  description: string;
  path?: string;
  schema?: Record<string, unknown>;
}

function setMeta(attr: 'name' | 'property', key: string, content: string) {
  let el = document.querySelector(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

/**
 * Updates document title, meta description, OpenGraph/Twitter tags, canonical URL, and Schema.org JSON-LD.
 */
export function useSEO({title, description, path, schema}: SEOOptions) {
  useEffect(() => {
    const fullTitle = title.includes('منصة المذاكرة') ? title : `${title} | منصة المذاكرة`;
    document.title = fullTitle;

    setMeta('name', 'description', description);
    setMeta('property', 'og:title', fullTitle);
    setMeta('property', 'og:description', description);
    setMeta('property', 'og:site_name', 'منصة المذاكرة');
    setMeta('name', 'twitter:title', fullTitle);
    setMeta('name', 'twitter:description', description);

    const canonicalUrl =
      typeof window !== 'undefined'
        ? `${window.location.origin}${path ?? window.location.pathname}`
        : '';

    if (canonicalUrl) {
      setMeta('property', 'og:url', canonicalUrl);
      let link = document.querySelector('link[rel="canonical"]');
      if (!link) {
        link = document.createElement('link');
        link.setAttribute('rel', 'canonical');
        document.head.appendChild(link);
      }
      link.setAttribute('href', canonicalUrl);
    }

    const scriptId = 'dynamic-jsonld-schema';
    let script = document.getElementById(scriptId) as HTMLScriptElement | null;
    if (!script) {
      script = document.createElement('script');
      script.id = scriptId;
      script.type = 'application/ld+json';
      document.head.appendChild(script);
    }

    const defaultSchema = {
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: 'منصة المذاكرة',
      url: canonicalUrl || undefined,
      inLanguage: 'ar',
      applicationCategory: 'EducationalApplication',
      operatingSystem: 'All',
      description,
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'EGP',
      },
    };

    script.textContent = JSON.stringify(schema ?? defaultSchema);
  }, [title, description, path, schema]);
}
