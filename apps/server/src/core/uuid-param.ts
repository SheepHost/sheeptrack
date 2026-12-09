import { Injectable, NotFoundException, type PipeTransform } from '@nestjs/common';
import { UUID_RE } from '../auth/auth.guard.js';

/** Path id that must be a UUID: anything else is a resource that cannot exist (404, like the guard does for :orgId and :projectId). */
@Injectable()
export class UuidParamPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== 'string' || !UUID_RE.test(value)) throw new NotFoundException();
    return value;
  }
}
