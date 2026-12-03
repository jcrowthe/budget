// Forces Node's clock in Playwright test workers (e2e/support/clock-check.sh): starts at FAKE_NOW, then advances in real time.
// Forces Node's clock in Playwright test workers: starts at FAKE_NOW, then advances in real time.
if (process.env.TEST_WORKER_INDEX !== undefined && process.env.FAKE_NOW) {
  const RealDate = Date;
  const offset = new RealDate(process.env.FAKE_NOW).getTime() - RealDate.now();
  class FakeDate extends RealDate {
    constructor(...a) {
      if (a.length === 0) super(RealDate.now() + offset);
      else super(...a);
    }
    static now() {
      return RealDate.now() + offset;
    }
  }
  globalThis.Date = FakeDate;
}
