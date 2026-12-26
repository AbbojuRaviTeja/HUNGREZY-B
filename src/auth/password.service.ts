import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';

/**
 * Passwords use argon2id, the OWASP-recommended default: memory-hard, so
 * guessing on GPUs is expensive. Parameters follow OWASP's minimum
 * (19 MiB, 2 iterations, 1 lane); the hash string records them, so they can
 * be raised later without breaking existing hashes.
 */
@Injectable()
export class PasswordService {
  private readonly options = {
    type: argon2.argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  } as const;

  /** Verified against when the email doesn't exist, so timing doesn't reveal it. */
  private dummyHash: Promise<string> | undefined;

  hash(password: string): Promise<string> {
    return argon2.hash(password, this.options);
  }

  async verify(hash: string | null, password: string): Promise<boolean> {
    if (hash === null) {
      this.dummyHash ??= this.hash('not-a-real-password');
      await argon2.verify(await this.dummyHash, password);
      return false;
    }
    return argon2.verify(hash, password);
  }
}
