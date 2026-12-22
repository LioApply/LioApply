import {
  detectBlockingGateFromHtml,
  extractCleanPageSnapshot,
} from './browser-security';

describe('browser-security', () => {
  it('ignores login modal password inputs and invisible reCAPTCHA badges on public job pages', () => {
    const publicJobs = 'Software Engineer Remote TypeScript Node.js NestJS. '.repeat(
      15,
    );
    const html = `
      <html>
        <body>
          <nav>Home | Jobs | Sign in</nav>
          <main>
            <h1>Vagas em Destaque</h1>
            <p>${publicJobs}</p>
            <a href="/jobs/1">Desenvolvedor Node.js Pleno</a>
            <a href="/jobs/2">Engenheiro Full Stack React</a>
            <a href="/jobs/3">Backend Engineer TypeScript</a>
          </main>
          <div role="dialog" aria-modal="true">
            <form><input type="email"/><input type="password"/></form>
          </div>
          <div class="grecaptcha-badge" data-sitekey="abc" data-size="invisible"></div>
          <iframe src="https://www.google.com/recaptcha/api2/anchor?size=invisible"></iframe>
        </body>
      </html>
    `;

    expect(
      detectBlockingGateFromHtml(html, 'https://www.linkedin.com/jobs/search/'),
    ).toBeUndefined();
  });

  it('still blocks real auth walls and explicit CAPTCHA / Turnstile challenges', () => {
    const loginHtml = `
      <html><body><form><input name="email"/><input type="password"/></form></body></html>
    `;
    expect(
      detectBlockingGateFromHtml(loginHtml, 'https://www.linkedin.com/uas/login'),
    )?.toMatchObject({ type: 'login_required' });

    const turnstileHtml = `
      <html><body><div class="cf-turnstile"></div><p>Verify you are human</p></body></html>
    `;
    expect(
      detectBlockingGateFromHtml(turnstileHtml, 'https://jobs.example.com/1'),
    )?.toMatchObject({ type: 'captcha' });

    expect(
      detectBlockingGateFromHtml(
        '<html><body></body></html>',
        'https://www.google.com/sorry/index',
      ),
    )?.toMatchObject({ type: 'captcha' });
  });

  it('extractCleanPageSnapshot strips noise/modals and returns clean text + deduplicated absolute links', () => {
    const html = `
      <html>
        <body>
          <header><nav><a href="/home">Menu</a></nav></header>
          <main>
            <h1>Vagas Node.js</h1>
            <p>Desenvolvedor Backend Remoto</p>
            <a href="/jobs/101">Senior Node.js Dev</a>
            <a href="/jobs/101">Duplicate link</a>
            <a href="javascript:void(0)">Ignore JS</a>
            <div role="dialog"><p>Faça login agora</p><a href="/login">Entrar</a></div>
            <script>window.secret = 123;</script>
          </main>
          <footer><a href="/privacy">Privacy</a></footer>
        </body>
      </html>
    `;

    const snap = extractCleanPageSnapshot(html, 'https://jobs.example.com/search');
    expect(snap.scopedSelector).toBe('main');
    expect(snap.text).toContain('Vagas Node.js');
    expect(snap.text).toContain('Desenvolvedor Backend Remoto');
    expect(snap.text).not.toContain('Faça login agora');
    expect(snap.text).not.toContain('window.secret');
    expect(snap.text).not.toContain('Privacy');
    expect(snap.links).toEqual([
      { text: 'Senior Node.js Dev', href: 'https://jobs.example.com/jobs/101' },
    ]);
  });
});
