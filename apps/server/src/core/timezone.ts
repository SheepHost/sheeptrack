import { registerDecorator, type ValidationOptions } from 'class-validator';

/** Shape of an IANA name (`UTC`, `Europe/Paris`, `America/Argentina/Buenos_Aires`, `Etc/GMT+5`): rejects UTC offsets such as `+01:00`, which Intl and PostgreSQL read with opposite signs. */
const IANA_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

/** True when `v` names a time zone the runtime knows. The project timezone ends up in `AT TIME ZONE` of every analysis: an unknown one fails them all. */
export function isTimeZone(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 64 || !IANA_SHAPE.test(v)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

export const IsTimeZone = (options?: ValidationOptions) => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isTimeZone', target: target.constructor, propertyName, options: { message: `${propertyName} must be an IANA time zone such as Europe/Paris or UTC`, ...options },
    validator: { validate: isTimeZone },
  });
