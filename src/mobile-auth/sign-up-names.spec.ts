import { checkSignUpNames } from './sign-up-names.js';

describe('checkSignUpNames', () => {
  it('keeps the names, trimmed', () => {
    expect(
      checkSignUpNames({ firstName: '  Fanta ', lastName: 'Keita' }),
    ).toEqual({ ok: true, names: { firstName: 'Fanta', lastName: 'Keita' } });
  });

  it('accepts exactly 100 characters', () => {
    const name = 'x'.repeat(100);
    expect(checkSignUpNames({ firstName: name, lastName: name }).ok).toBe(true);
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['blank', '   '],
    ['a number', 42],
    ['an object', { name: 'Fanta' }],
  ])('requires a first name that is %s', (_, firstName) => {
    expect(checkSignUpNames({ firstName, lastName: 'Keita' })).toEqual({
      ok: false,
      errors: [{ field: 'firstName', errors: ['Le prénom est requis'] }],
    });
  });

  it('refuses a name over 100 characters once trimmed', () => {
    expect(
      checkSignUpNames({ firstName: 'Fanta', lastName: 'x'.repeat(101) }),
    ).toEqual({
      ok: false,
      errors: [
        {
          field: 'lastName',
          errors: ['Le nom doit contenir 1 à 100 caractères'],
        },
      ],
    });
  });

  it('gives the first name first when both are wrong', () => {
    const result = checkSignUpNames({});
    expect(result).toEqual({
      ok: false,
      errors: [
        { field: 'firstName', errors: ['Le prénom est requis'] },
        { field: 'lastName', errors: ['Le nom est requis'] },
      ],
    });
  });
});
