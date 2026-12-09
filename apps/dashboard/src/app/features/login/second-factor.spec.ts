import { cleanSecondFactor, isSecondFactor } from './second-factor';

describe('second factor input', () => {
  it('accepts a 6-digit code and a backup code in any spelling', () => {
    for (const ok of ['123456', 'abcde-fghjk', 'abcdefghjk', 'ABCDE-FGHJK', cleanSecondFactor(' abcde fghjk ')]) expect(isSecondFactor(ok)).toBe(true);
  });

  it('refuses codes one character off, with look-alike letters or with stray characters', () => {
    for (const bad of ['', '12345', '1234567', 'abcde-fghj', 'abcde-fghjkm', 'abcde-fghji', 'abcdo-fghjk', 'abcde--fghjk', 'abcde_fghjk', '12345a']) expect(isSecondFactor(bad), bad).toBe(false);
  });
});
