import { notFound } from 'next/navigation';
import {
  DirectionPage,
  directionMetadata,
} from '../../../components/content/direction-page';
import { panelDirections } from '../../../components/content/directions';

type Props = { params: Promise<{ slug: string }> };
export const dynamicParams = false;

export function generateStaticParams() {
  return panelDirections.map(({ slug }) => ({ slug }));
}

export async function generateMetadata({ params }: Props) {
  const { slug } = await params;
  const direction = panelDirections.find((item) => item.slug === slug);
  if (!direction) notFound();
  return directionMetadata('panels', direction);
}

export default async function Page({ params }: Props) {
  const { slug } = await params;
  const direction = panelDirections.find((item) => item.slug === slug);
  if (!direction) notFound();
  return (
    <DirectionPage
      kind="panels"
      direction={direction}
      directions={panelDirections}
    />
  );
}
