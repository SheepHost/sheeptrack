/** Second factor typed by the user: a 6-digit TOTP code or a backup code (`abcde-fghij`: the dash, spaces and case do not matter to the server). */
export const cleanSecondFactor = (c: string): string => c.replace(/\s/g, '');

export const isSecondFactor = (c: string): boolean =>
  /^\d{6}$/.test(c) || /^[abcdefghjkmnpqrstuvwxyz2-9]{5}-?[abcdefghjkmnpqrstuvwxyz2-9]{5}$/i.test(c);
