import argon2 from 'argon2';

/** The one password hash of the server (accounts, share links): argon2id with the library's default cost. */
export const hashPassword = (password: string): Promise<string> => argon2.hash(password, { type: argon2.argon2id });

/** Constant-time check (argon2 compares the digests itself); a malformed hash is a mismatch, never an exception. */
export const verifyPassword = (hash: string, password: string): Promise<boolean> => argon2.verify(hash, password).catch(() => false);
