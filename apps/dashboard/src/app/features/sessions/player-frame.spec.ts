import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AuthApi } from '../../core/api';
import { PlayerFrame } from './player-frame';

const flush = async () => { for (let i = 0; i < 5; i++) { await Promise.resolve(); TestBed.tick(); } await new Promise((r) => setTimeout(r)); TestBed.tick(); };

describe('PlayerFrame', () => {
  it('a config that fails to load is an error to retry, not a silent fallback to the internal player for good', async () => {
    const config = vi.fn().mockReturnValueOnce(throwError(() => new Error('down'))).mockReturnValue(of({ playerOrigin: 'https://player.example.com' }));
    TestBed.configureTestingModule({ providers: [{ provide: AuthApi, useValue: { config } }] });
    const frame = TestBed.inject(PlayerFrame);
    await flush();
    expect(frame.failed()).toBe(true);
    expect(frame.embed()).toBeUndefined(); // no iframe: the internal player would be the wrong one
    frame.retry();
    await flush();
    expect(frame.failed()).toBe(false);
    expect(frame.embed()).toMatchObject({ external: true, target: 'https://player.example.com' });
    expect(config).toHaveBeenCalledTimes(2);
  });

  it('without a configured player origin it embeds the internal one', async () => {
    TestBed.configureTestingModule({ providers: [{ provide: AuthApi, useValue: { config: () => of({}) } }] });
    const frame = TestBed.inject(PlayerFrame);
    await flush();
    expect(frame.failed()).toBe(false);
    expect(frame.embed()).toMatchObject({ external: false, target: '*' });
  });
});
