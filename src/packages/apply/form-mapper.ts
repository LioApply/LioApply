import { FieldFillAction, FormFieldSnapshot } from '../../interfaces/apply/apply.interface';
import { BaseCvData } from '../../interfaces/cv/cv.interface';

const ensureHttpsUrl = (raw?: string): string => {
  const trimmed = (raw || '').trim();
  return !trimmed ? '' : /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
};

const splitFullName = (fullName: string): [string, string] => {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  return [parts[0] || '', parts.slice(1).join(' ')];
};

/**
 * Deterministically maps `BaseCvData` (`cv.base.yaml`) and optional `customAnswers`
 * onto inspected ATS form fields, identifying any remaining `missingRequiredFields`.
 */
export function mapCvToFormFields(
  fields: FormFieldSnapshot[],
  cv: BaseCvData,
  options?: { cvFileName?: string; customAnswers?: Record<string, string> },
): { proposedActions: FieldFillAction[]; missingRequiredFields: string[] } {
  const proposedActions: FieldFillAction[] = [];
  const missingRequiredFields: string[] = [];
  const [firstName, lastName] = splitFullName(cv.name || '');
  const exp = cv.experience?.[0];
  const customEntries = Object.entries(options?.customAnswers || {}).filter(([, v]) => v?.trim());

  const rules: Array<[(f: FormFieldSnapshot, key: string) => boolean, () => string]> = [
    [(f, k) => f.type === 'email' || /\be-?mail\b/.test(k), () => cv.contact?.email || ''],
    [(f, k) => f.type === 'tel' || /\b(phone|telefone|celular|whatsapp|mobile)\b/.test(k), () => cv.contact?.phone || ''],
    [(_, k) => /\b(first[_ -]?name|primeiro nome|given name)\b/.test(k), () => firstName],
    [(_, k) => /\b(last[_ -]?name|sobrenome|family name|surname)\b/.test(k), () => lastName],
    [(_, k) => /\b(full[_ -]?name|nome completo|^nome\b|^name\b|your name)\b/.test(k), () => cv.name || ''],
    [(_, k) => /\blinkedin\b/.test(k), () => ensureHttpsUrl(cv.contact?.linkedin)],
    [(_, k) => /\bgithub\b/.test(k), () => ensureHttpsUrl(cv.contact?.github)],
    [(_, k) => /\b(portfolio|website|site pessoal|personal site|blog)\b/.test(k), () => ensureHttpsUrl(cv.contact?.website || cv.contact?.github)],
    [(_, k) => /\b(location|cidade|city|localiza[cç][aã]o|endere[cç]o)\b/.test(k), () => cv.contact?.location || exp?.location || ''],
    [(_, k) => /\b(current company|empresa atual)\b/.test(k), () => exp?.company || ''],
    [(_, k) => /\b(current title|cargo atual|headline)\b/.test(k), () => exp?.title || cv.headline || ''],
    [(f, k) => f.tag === 'textarea' && /\b(cover letter|carta|summary|resumo|sobre voc[eê]|additional info)\b/.test(k), () => cv.summary || ''],
  ];

  for (const field of fields) {
    const key = `${field.label} ${field.name || ''} ${field.type}`.toLowerCase();
    const fieldKeys = [field.ref, field.name, field.label].filter(Boolean).map((k) => k!.toLowerCase());
    const customVal = customEntries.find(([k]) => fieldKeys.includes(k.trim().toLowerCase()))?.[1]?.trim();

    if (field.type === 'file' && (/resume|cv|curr[ií]culo|anexo|arquivo/i.test(key) || !proposedActions.some((a) => a.kind === 'file'))) {
      proposedActions.push({ selector: field.selector, label: field.label, value: options?.cvFileName || 'curriculo.pdf', kind: 'file' });
      continue;
    }

    if (customVal) {
      const kind = field.tag === 'select' ? 'select' : field.type === 'checkbox' ? 'checkbox' : 'text';
      proposedActions.push({ selector: field.selector, label: field.label, value: customVal, kind });
      continue;
    }

    let value = rules.find(([match]) => match(field, key))?.[1]() || '';
    if (value && field.tag === 'select' && field.options?.length) {
      value = field.options.find((o) => o.toLowerCase().includes(value.toLowerCase())) || '';
    }

    if (value) {
      proposedActions.push({ selector: field.selector, label: field.label, value, kind: field.tag === 'select' ? 'select' : 'text' });
    } else if (field.required) {
      missingRequiredFields.push(field.label);
    }
  }

  return { proposedActions, missingRequiredFields };
}
