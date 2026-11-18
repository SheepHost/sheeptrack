import { HttpErrorResponse } from '@angular/common/http';
import { aiKeyErrorKey } from './organization-ai';

describe('aiKeyErrorKey', () => {
  it('tells a refused key from a malformed one and from other failures', () => {
    expect(aiKeyErrorKey(new HttpErrorResponse({ status: 400, error: { reason: 'refused' } }))).toBe('org.ai.refused');
    expect(aiKeyErrorKey(new HttpErrorResponse({ status: 400, error: { reason: 'format' } }))).toBe('org.ai.format');
    expect(aiKeyErrorKey(new HttpErrorResponse({ status: 500 }))).toBe('org.ai.saveFailed');
  });
});
