import { Container } from '../ui/primitives';

export function SiteFooter() {
  return (
    <footer className="site-footer" id="platform-status">
      <Container>
        <div className="site-footer__inner">
          <a className="site-footer__brand" href="/">
            STDU <span>SHOP</span>
          </a>
          <a className="site-footer__top" href="#main">
            Наверх <span aria-hidden="true">↑</span>
          </a>
        </div>
        <nav aria-label="Разделы сайта" className="site-footer__links">
          <a href="/catalog">Каталог оборудования</a>
          <a href="/panels">Электрощиты</a>
          <a href="/engineering">Проектирование и программирование</a>
        </nav>
      </Container>
    </footer>
  );
}
