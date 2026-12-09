/**
 * Told when a person was erased (right to erasure), after the rows and blobs are gone. A module of ee/ may provide it
 * (the `s3_export` module leaves a note in the customer's bucket, where copies of the data may sit); the core works without one.
 * A hook failure never fails the erasure: implementations must catch their own errors.
 */
export const PERSON_ERASURE_HOOK = Symbol.for('sheeptrack.person-erasure-hook');

export interface PersonErasureHook {
  onErased(orgId: string, projectId: string, distinctIds: string[]): Promise<void>;
}
