import { BadRequestException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Page } from 'playwright';
import {
  assertSafeExternalUrl,
  AutoApplyService,
  createApplyEngine,
  detectBlockingGateFromHtml,
  extractFormSnapshotFromHtml,
  LioApplyApplyModule,
  mapCvToFormFields,
} from '@lioapply/apply';
import { BaseCvData } from '../../interfaces/cv/cv.interface';
import { ApplicationRepository } from '../../repositories/application.repository';
import { ApplicationTrackingService } from '../../services/applications/application-tracking.service';
import { CvConfigService } from '../../services/cv/cv-config.service';
import { parseWhatsappBotCommand } from '../../services/cv/cv-webhook.parser';

const SAMPLE_CV: BaseCvData = {
  name: 'José Henrique',
  headline: 'Full Stack Engineer',
  contact: {
    email: 'jose@example.com',
    phone: '+55 41 99999-0000',
    location: 'Curitiba, Brasil',
    linkedin: 'linkedin.com/in/jose-dev',
    github: 'github.com/jose-dev',
    website: 'jose.dev',
  },
  summary: 'Engenheiro Full Stack com experiência em TypeScript, NestJS e React.',
  experience: [
    {
      title: 'Full Stack Developer',
      company: 'Acme Tech',
      location: 'Remoto',
      dates: '2024 – Presente',
      description: ['Construiu APIs escaláveis com NestJS.'],
    },
  ],
  projects: [],
  education: [{ institution: 'UFPR', degree: 'Ciência da Computação', dates: '2021 – 2025' }],
  languages: [{ language: 'Inglês', level: 'Avançado' }],
  technologies: { languages: 'TypeScript, Python' },
};

const GREENHOUSE_FORM_HTML = `
  <html>
    <head><title>Job Application for Backend Engineer at Stripe</title></head>
    <body>
      <form id="application_form">
        <label for="first_name">First Name *</label>
        <input id="first_name" name="first_name" type="text" required />

        <label for="last_name">Last Name *</label>
        <input id="last_name" name="last_name" type="text" required />

        <label for="email">Email *</label>
        <input id="email" name="email" type="email" required />

        <label for="phone">Phone</label>
        <input id="phone" name="phone" type="tel" />

        <label for="resume">Resume/CV *</label>
        <input id="resume" name="resume" type="file" required />

        <label for="linkedin_profile">LinkedIn Profile</label>
        <input id="linkedin_profile" name="linkedin_profile" type="text" />

        <label for="cover_letter">Additional Information / Summary</label>
        <textarea id="cover_letter" name="cover_letter"></textarea>

        <button id="submit_app" type="submit">Submit Application</button>
      </form>
    </body>
  </html>
`;

describe('@lioapply/apply — Generic Browser Form Engine, Dry-Run & Connectors (#11, #29)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioapply-apply-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('exposes LioApplyApplyModule and createApplyEngine SDK', () => {
    expect(LioApplyApplyModule.register().module).toBe(LioApplyApplyModule);
    const engine = createApplyEngine({ baseCv: './cv.base.example.yaml' });
    expect(typeof engine.dryRun).toBe('function');
    expect(typeof engine.confirm).toBe('function');
  });

  it('blocks SSRF / private / non-HTTP URLs in assertSafeExternalUrl', () => {
    expect(() => assertSafeExternalUrl('file:///etc/passwd')).toThrow(/Protocolo não permitido/);
    expect(() => assertSafeExternalUrl('http://127.0.0.1:3000/health')).toThrow(/anti-SSRF/);
    expect(() => assertSafeExternalUrl('http://169.254.169.254/latest/meta-data')).toThrow(/anti-SSRF/);
    expect(() => assertSafeExternalUrl('http://postgres:5432')).toThrow(/anti-SSRF/);
    expect(assertSafeExternalUrl('https://boards.greenhouse.io/stripe/jobs/1').hostname).toBe('boards.greenhouse.io');
  });

  it('detects CAPTCHAs and login walls safely without attempting bypass', () => {
    const captchaHtml = '<html><body><div class="cf-turnstile" data-sitekey="abc"></div></body></html>';
    expect(detectBlockingGateFromHtml(captchaHtml, 'https://jobs.lever.co/acme/1')?.type).toBe('captcha');

    const loginHtml = '<html><body><form><input name="user"/><input type="password" name="pw"/></form></body></html>';
    expect(detectBlockingGateFromHtml(loginHtml, 'https://www.linkedin.com/uas/login')?.type).toBe('login_required');
  });

  it('extracts ATS form fields and maps BaseCvData accurately', () => {
    const snap = extractFormSnapshotFromHtml(GREENHOUSE_FORM_HTML, 'https://boards.greenhouse.io/stripe/jobs/99');
    expect(snap.blockingGate).toBeUndefined();
    expect(snap.fields).toHaveLength(7);
    expect(snap.submitButtonSelector).toBe('[id="submit_app"]');

    const mapped = mapCvToFormFields(snap.fields, SAMPLE_CV, { cvFileName: 'Jose_Stripe.pdf' });
    expect(mapped.missingRequiredFields).toEqual([]);
    expect(mapped.proposedActions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ selector: '#first_name', value: 'José', kind: 'text' }),
        expect.objectContaining({ selector: '#last_name', value: 'Henrique', kind: 'text' }),
        expect.objectContaining({ selector: '#email', value: 'jose@example.com', kind: 'text' }),
        expect.objectContaining({ selector: '#resume', value: 'Jose_Stripe.pdf', kind: 'file' }),
        expect.objectContaining({ selector: '#linkedin_profile', value: 'https://linkedin.com/in/jose-dev' }),
      ]),
    );
  });

  it('executes dry-run without submitting, then submits on confirmAndSubmit and updates tracking (#16)', async () => {
    const cvConfig = { getBaseCv: () => SAMPLE_CV } as unknown as CvConfigService;
    const repo = new ApplicationRepository(path.join(tmpDir, 'apps.json'));
    const tracking = new ApplicationTrackingService(repo);
    const service = new AutoApplyService(cvConfig, undefined, undefined, tracking);

    const filled: Record<string, string> = {};
    let uploadedFile = '';
    let submitClicked = false;

    const makeMockPage = (html: string, url = 'https://boards.greenhouse.io/stripe/jobs/99'): Page =>
      ({
        goto: jest.fn().mockResolvedValue(undefined),
        url: () => url,
        content: jest.fn().mockResolvedValue(html),
        waitForLoadState: jest.fn().mockResolvedValue(undefined),
        screenshot: jest.fn().mockResolvedValue(Buffer.from('PNG_EVIDENCE')),
        locator: (sel: string) => ({
          first: () => ({
            count: async () => 0,
            fill: async (val: string) => {
              filled[sel] = val;
            },
            setInputFiles: async (file: string) => {
              uploadedFile = file;
            },
            click: async () => {
              if (sel === '[id="submit_app"]') submitClicked = true;
            },
          }),
        }),
      }) as unknown as Page;

    // 1. Dry-run: inspects & creates plan WITHOUT clicking submit
    const dryRes = await service.prepareDryRun(
      { url: 'https://boards.greenhouse.io/stripe/jobs/99' },
      async (fn) => fn(makeMockPage(GREENHOUSE_FORM_HTML)),
    );
    expect(dryRes.status).toBe('dry_run');
    expect(submitClicked).toBe(false);
    expect(dryRes.plan.planId).toBe('ap-1');

    const savedApps = await tracking.listApplications();
    expect(savedApps.applications[0].status).toBe('saved');

    // 2. Explicit confirmation: fills fields, attaches resume, clicks submit, updates status -> 'applied'
    const subRes = await service.confirmAndSubmit('ap-1', undefined, async (fn) =>
      fn(makeMockPage(GREENHOUSE_FORM_HTML)),
    );
    expect(subRes.status).toBe('submitted');
    expect(submitClicked).toBe(true);
    expect(filled['#first_name']).toBe('José');
    expect(filled['#email']).toBe('jose@example.com');
    expect(uploadedFile).toBe('curriculo.pdf');
    expect(subRes.screenshotBuffer?.toString()).toBe('PNG_EVIDENCE');

    const updatedApp = await tracking.getApplication(subRes.applicationId!);
    expect(updatedApp.status).toBe('applied');
  });

  it('aborts cleanly on CAPTCHA during dry-run and blocks submission if required fields are missing', async () => {
    const cvConfig = { getBaseCv: () => SAMPLE_CV } as unknown as CvConfigService;
    const service = new AutoApplyService(cvConfig);

    const captchaPage = {
      goto: jest.fn(),
      url: () => 'https://jobs.lever.co/acme/1',
      content: async () => '<html><body><div class="g-recaptcha"></div></body></html>',
    } as unknown as Page;

    const blocked = await service.prepareDryRun(
      { url: 'https://jobs.lever.co/acme/1' },
      async (fn) => fn(captchaPage),
    );
    expect(blocked.status).toBe('blocked');
    expect(blocked.plan.blockingGate?.type).toBe('captcha');

    const formWithMissingRequired = `
      <html><body><form>
        <label for="cpf">CPF Obrigatório *</label>
        <input id="cpf" name="cpf" type="text" required />
        <button type="submit">Enviar</button>
      </form></body></html>`;
    const missingPage = {
      goto: jest.fn(),
      url: () => 'https://inhire.com.br/vagas/1',
      content: async () => formWithMissingRequired,
      locator: () => ({ first: () => ({ count: async () => 0 }) }),
    } as unknown as Page;

    const dryMissing = await service.prepareDryRun(
      { url: 'https://inhire.com.br/vagas/1' },
      async (fn) => fn(missingPage),
    );
    expect(dryMissing.plan.missingRequiredFields).toEqual(['CPF Obrigatório']);

    await expect(
      service.confirmAndSubmit(dryMissing.plan.planId, undefined, async (fn) => fn(missingPage)),
    ).rejects.toThrow(BadRequestException);
  });

  it('parses /apply WhatsApp commands', () => {
    expect(parseWhatsappBotCommand('/apply #42')).toEqual({ type: 'apply_dry_run', jobId: 42 });
    expect(parseWhatsappBotCommand('/apply https://jobs.ashbyhq.com/acme/1')).toEqual({
      type: 'apply_dry_run',
      url: 'https://jobs.ashbyhq.com/acme/1',
    });
    expect(parseWhatsappBotCommand('/apply confirm ap-1')).toEqual({
      type: 'apply_confirm',
      planId: 'ap-1',
    });
    expect(parseWhatsappBotCommand('/apply cancel ap-1')).toEqual({
      type: 'apply_cancel',
      planId: 'ap-1',
    });
  });
});
