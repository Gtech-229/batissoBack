import type { ValidationErrorDetail } from '../common/errors/error-response.js';

const NAME_MAX = 100;

/** The names a sign-up stores, trimmed. */
export interface SignUpNames {
  firstName: string;
  lastName: string;
}

/**
 * Checks the names sent with the PIN step of a sign-up. Only a sign-up reads
 * them: an existing user keeps theirs, whatever was sent. Each must be text,
 * 1 to 100 characters once trimmed. Errors come in the order firstName,
 * lastName, with the messages the app shows.
 */
export function checkSignUpNames(names: {
  firstName?: unknown;
  lastName?: unknown;
}):
  | { ok: true; names: SignUpNames }
  | { ok: false; errors: ValidationErrorDetail[] } {
  const fields = [
    ['firstName', names.firstName, 'Le prénom'],
    ['lastName', names.lastName, 'Le nom'],
  ] as const;
  const errors: ValidationErrorDetail[] = [];
  const trimmed: Partial<SignUpNames> = {};
  for (const [field, value, label] of fields) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text === '') {
      errors.push({ field, errors: [`${label} est requis`] });
    } else if (text.length > NAME_MAX) {
      errors.push({
        field,
        errors: [`${label} doit contenir 1 à ${NAME_MAX} caractères`],
      });
    } else {
      trimmed[field] = text;
    }
  }
  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, names: trimmed as SignUpNames };
}
