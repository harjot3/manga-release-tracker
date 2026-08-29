import { describe, expect, it, vi } from "vitest";

import { backoffDelay, withRetry } from "../../src/lib/backoff.js";

describe("backoffDelay", () => {
  it("grows exponentially from the base delay (jitter pinned to the cap)", () => {
    const random = () => 1; // pushes full jitter to its maximum
    expect(backoffDelay(1, { baseDelayMs: 100, random })).toBe(100);
    expect(backoffDelay(2, { baseDelayMs: 100, random })).toBe(200);
    expect(backoffDelay(3, { baseDelayMs: 100, random })).toBe(400);
    expect(backoffDelay(4, { baseDelayMs: 100, random })).toBe(800);
  });

  it("never exceeds maxDelayMs", () => {
    const random = () => 1;
    expect(
      backoffDelay(10, { baseDelayMs: 100, maxDelayMs: 500, random }),
    ).toBe(500);
  });

  it("applies full jitter across [0, cap]", () => {
    expect(backoffDelay(3, { baseDelayMs: 100, random: () => 0 })).toBe(0);
    expect(backoffDelay(3, { baseDelayMs: 100, random: () => 0.5 })).toBe(200);
    expect(backoffDelay(3, { baseDelayMs: 100, random: () => 0.99 })).toBe(396);
  });
});

describe("withRetry", () => {
  const noSleep = () => Promise.resolve();

  it("returns immediately when the function succeeds", async () => {
    const fn = vi.fn().mockResolvedValue("ok");
    const sleep = vi.fn(noSleep);

    await expect(withRetry(fn, { sleep })).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("retries with backoff, then succeeds", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue("ok");
    const sleep = vi.fn(noSleep);

    await expect(
      withRetry(fn, { sleep, baseDelayMs: 100, random: () => 0.5 }),
    ).resolves.toBe("ok");

    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[50], [100]]); // floor(0.5 * {100, 200})
  });

  it("throws the last error once retries are exhausted", async () => {
    const err = new Error("always fails");
    const fn = vi.fn().mockRejectedValue(err);
    const sleep = vi.fn(noSleep);

    await expect(withRetry(fn, { sleep, retries: 2 })).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(3); // initial attempt + 2 retries
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("fails fast when isRetryable returns false", async () => {
    const err = new Error("fatal");
    const fn = vi.fn().mockRejectedValue(err);
    const sleep = vi.fn(noSleep);
    const isRetryable = vi.fn().mockReturnValue(false);

    await expect(withRetry(fn, { sleep, isRetryable })).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(isRetryable).toHaveBeenCalledWith(err);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("reports each retry through onRetry", async () => {
    const boom = new Error("boom");
    const fn = vi.fn().mockRejectedValueOnce(boom).mockResolvedValue("ok");
    const onRetry = vi.fn();

    await withRetry(fn, {
      sleep: noSleep,
      onRetry,
      baseDelayMs: 100,
      random: () => 0,
    });

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith({
      attempt: 1,
      delayMs: 0,
      error: boom,
    });
  });
});
