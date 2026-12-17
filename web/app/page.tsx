import type { Metadata } from 'next';
import { SITE_DESCRIPTION, SITE_NAME } from './lib/site';
import { seoMetadata } from './lib/page-metadata';
import { contentValue, fetchPageContent } from './lib/page-content';
import { fetchCategories, fetchFeaturedProducts } from './lib/shop';
import HomeClient from './home-client';

/**
 * Server wrapper for the home page. The page itself is interactive (search,
 * carousels), but title, description and structured data must be server-
 * rendered or a crawler sees an empty shell.
 */

export async function generateMetadata(): Promise<Metadata> {
  const content = await fetchPageContent('home');
  // No title: home uses the layout's default rather than the "%s | Brand"
  // template, so it reads as the site rather than a section of it.
  return seoMetadata({
    key: 'home',
    path: '/',
    description: SITE_DESCRIPTION,
    shareTitle: `Drip Emporium | Quality Affordable Shoes & Sneakers in Nairobi`,
    image: contentValue(content, 'hero.backgroundImage', ''),
  });
}

export default async function HomePage() {
  // FAQPage structured data lives on /faq, not here -- it's sourced from the
  // same content a visitor actually sees there, so an assistant quoting an
  // answer links to the page that contains it rather than a duplicate that
  // could drift out of sync.
  //
  // Content, the featured rail and categories are fetched here so they arrive in the HTML. Fetched in the browser, the hero photo was only
  // known after the scripts had run and a request had come back, which put the largest paint at 19 s on a slow phone. All three are cached
  // for a minute (see the `revalidate` fetches they use), so the page is not a round trip to the API on every visit.
  const [content, featured, categories] = await Promise.all([
    fetchPageContent('home', { revalidate: 60 }),
    fetchFeaturedProducts(10, null, { revalidate: 60 }),
    fetchCategories({ revalidate: 300 }),
  ]);
  return <HomeClient initialContent={content} initialFeatured={featured} initialCategories={categories} />;
}
