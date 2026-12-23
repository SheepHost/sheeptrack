import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { apiUrl, seg } from '../../core/api';
import { Lang } from '../../core/settings';

/** `text` is the whole published file, front matter included: its SHA-256 is `sha256`. Show it through `contractBody`. */
export interface LegalDocument { language: Lang; version: string; date: string; text: string; sha256: string }
export interface Bilingual { fr: string; en: string }
export interface Subprocessor { name: string; purpose: Bilingual; data?: Bilingual; location: Bilingual; transfer: Bilingual; optional: boolean; link?: string }

export interface Acceptance {
  id: string; version: string; documentDate: string; language: Lang; textSha256: string;
  legalName: string; address: string; registrationNumber: string | null; country: string; signatoryName: string; signatoryTitle: string;
  /** The account that accepted, copied as text at that time. */
  userName: string | null; userEmail: string; userRole: string; organizationName: string; acceptedAt: string;
}
/** Why nothing can be accepted: the published text is a draft, a file is missing, or the two languages do not hold the same version. */
export type LegalProblem = 'draft' | 'missing' | 'mismatch' | null;
export type OrgContract =
  | { available: false }
  | { available: true; problem: LegalProblem; documents: Record<Lang, LegalDocument | null>; acceptances: Acceptance[]; upToDate: boolean };

export interface ContractStatus { available: boolean; state: 'none' | 'accept' | 'renew' | 'done'; version: string | null; deadline: string | null; firstProject: boolean }
export interface AcceptInput {
  language: Lang; sha256: string; previousId: string | null; legalName: string; address: string; registrationNumber?: string; country: string;
  signatoryName: string; signatoryTitle: string; authorized: true;
}
export interface SupportGrant { id: string; expiresAt: string; revokedAt: string | null; createdAt: string }

/** The contract of the hosted offer (data processing agreement), its sub-processors, and the support access an owner grants. */
@Injectable({ providedIn: 'root' })
export class LegalApi {
  private readonly http = inject(HttpClient);
  private org(id: string, path: string) { return apiUrl(`/organizations/${seg(id)}${path}`); }
  /** Without login. 404 when the instance offers no contract. */
  published(lang: Lang) { return this.http.get<LegalDocument & { draft: boolean }>(apiUrl('/legal/dpa'), { params: { lang } }); }
  subprocessors() { return this.http.get<{ items: Subprocessor[] }>(apiUrl('/legal/subprocessors')); }
  contract(orgId: string) { return this.http.get<OrgContract>(this.org(orgId, '/dpa')); }
  status(orgId: string) { return this.http.get<ContractStatus>(this.org(orgId, '/dpa/status')); }
  /** `mailedTo`: where the copy goes, null when the instance sends no mail. */
  accept(orgId: string, body: AcceptInput) { return this.http.post<{ id: string; mailedTo: string | null }>(this.org(orgId, '/dpa/acceptances'), body); }
  acceptance(orgId: string, id: string) { return this.http.get<Acceptance & { text: string }>(this.org(orgId, `/dpa/acceptances/${seg(id)}`)); }
  /** A plain link: the browser downloads the exact file. */
  textUrl(orgId: string, id: string) { return this.org(orgId, `/dpa/acceptances/${seg(id)}/text`); }
  supportGrants(orgId: string) { return this.http.get<SupportGrant[]>(this.org(orgId, '/support-access')); }
  grantSupport(orgId: string, hours: number) { return this.http.post<SupportGrant>(this.org(orgId, '/support-access'), { hours }); }
  withdrawSupport(orgId: string, grantId: string) { return this.http.delete<void>(this.org(orgId, `/support-access/${seg(grantId)}`)); }
}
