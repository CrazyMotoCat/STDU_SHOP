import type { Metadata } from 'next';
import Image from 'next/image';
import { PublicLayout } from '../components/layouts/page-layouts';
import { ImmersiveHero } from '../components/home/immersive-hero';
import { HomeDirections } from '../components/home/home-directions';
import { HomeMotionFrame } from '../components/home/home-motion-frame';
import { IndustrialAtmosphere } from '../components/home/industrial-atmosphere';
import { EngineeringMotionShowcase } from '../components/visual/engineering-motion-showcase';
import { Container, Section } from '../components/ui/primitives';
import { getPublicPageMetadata } from '../lib/seo';
import './home.css';

export const metadata: Metadata = { ...getPublicPageMetadata('/') };

export default function Home() {
  return (
    <PublicLayout>
      <HomeMotionFrame>
        <ImmersiveHero />
        <HomeDirections />
        <Section aria-labelledby="overview-title" className="overview-section">
          <IndustrialAtmosphere />
          <Container>
            <div className="section-heading section-heading--compact">
              <div>
                <p className="eyebrow">СТРУКТУРА ПЛАТФОРМЫ</p>
                <h2 id="overview-title">Инженерная схема.</h2>
              </div>
              <p>
                Схема показывает, как компоненты, компоновка шкафа и управление
                связаны в одном решении.
              </p>
            </div>
            <EngineeringMotionShowcase />
            <div className="engineering-principle">
              <span className="engineering-principle__label">
                ИНЖЕНЕРНЫЙ ПОДХОД
              </span>
              <p>
                Техническое решение формируется по исходной документации и
                проходит проверку инженером.
              </p>
            </div>
          </Container>
        </Section>
        <Section className="closing-section" tone="dark">
          <Image
            alt=""
            className="closing-section__photo"
            fill
            sizes="100vw"
            src="/images/engineering/closing-terminal-macro.webp"
          />
          <div aria-hidden="true" className="closing-section__veil" />
          <IndustrialAtmosphere variant="closing" />
          <Container className="closing-section__inner">
            <div>
              <p className="eyebrow">GRAPHITE &amp; PETROL</p>
              <h2>Инженерная ясность начинается с исходных данных.</h2>
            </div>
            <p>
              STDU SHOP — платформа для последовательной инженерной проработки.
            </p>
          </Container>
        </Section>
      </HomeMotionFrame>
    </PublicLayout>
  );
}
