import { notFound } from 'next/navigation';
import {
  DirectionPage,
  directionMetadata,
} from '../../../components/content/direction-page';
import { engineeringDirections } from '../../../components/content/directions';

type Props = { params: Promise<{ slug: string }> };
export const dynamicParams = false;

export function generateStaticParams() {
  return engineeringDirections.map(({ slug }) => ({ slug }));
}

export async function generateMetadata({ params }: Props) {
  const { slug } = await params;
  const direction = engineeringDirections.find((item) => item.slug === slug);
  if (!direction) notFound();
  return directionMetadata('engineering', direction);
}

export default async function Page({ params }: Props) {
  const { slug } = await params;
  const direction = engineeringDirections.find((item) => item.slug === slug);
  if (!direction) notFound();
  return (
    <DirectionPage
      kind="engineering"
      direction={direction}
      directions={engineeringDirections}
    />
  );
}
