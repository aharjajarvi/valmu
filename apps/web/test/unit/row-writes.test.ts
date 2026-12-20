// The write chain of one row (apps/web/src/lib/row-writes.ts; CI run 43630581068).
import { describe, expect, it } from 'vitest';
import { createRowWrites } from '../../src/lib/row-writes.ts';

/** A send whose answer is given by hand: `answer(version)` or `fail()`. */
function held() {
  const sent: number[] = [];
  let answer: (v: number) => void = () => {};
  let fail: () => void = () => {};
  const send = (version: number) => {
    sent.push(version);
    return new Promise<{ version: number }>((resolve, reject) => {
      answer = (v) => resolve({ version: v });
      fail = () => reject(new Error('refused'));
    });
  };
  return { sent, send, answer: (v: number) => answer(v), fail: () => fail() };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('row writes', () => {
  it('sends the second write of a row only after the first is answered, with the first answer’s version', async () => {
    const rows = createRowWrites();
    const a = held();
    const b = held();
    const first = rows.write('t1', 4, a.send);
    const second = rows.write('t1', 4, b.send);
    await tick();
    expect(a.sent).toEqual([4]);
    expect(b.sent).toEqual([]);
    a.answer(5);
    await first;
    await tick();
    expect(b.sent).toEqual([5]);
    b.answer(6);
    expect((await second).version).toBe(6);
    expect(rows.version('t1', 4)).toBe(6);
  });

  it('keeps a newer version the user saw (a change elsewhere that this client has read)', async () => {
    const rows = createRowWrites();
    const a = held();
    void rows.write('t1', 2, a.send);
    await tick();
    a.answer(3);
    await rows.settled(['t1']);
    expect(rows.version('t1', 7)).toBe(7);
  });

  it('a refused write does not stop the next one, which is sent with the last answered version', async () => {
    const rows = createRowWrites();
    const a = held();
    const b = held();
    const first = rows.write('t1', 1, a.send);
    const second = rows.write('t1', 1, b.send);
    await tick();
    a.fail();
    await expect(first).rejects.toThrow('refused');
    await tick();
    expect(b.sent).toEqual([1]);
    b.answer(2);
    await second;
  });

  it('writes of other rows are not held', async () => {
    const rows = createRowWrites();
    const a = held();
    const b = held();
    void rows.write('t1', 1, a.send);
    void rows.write('t2', 9, b.send);
    await tick();
    expect(a.sent).toEqual([1]);
    expect(b.sent).toEqual([9]);
  });

  it('settled waits for every write of the rows sent so far and never rejects', async () => {
    const rows = createRowWrites();
    const a = held();
    void rows.write('t1', 1, a.send).catch(() => {});
    let done = false;
    const waiting = rows.settled(['t1', 't2']).then(() => {
      done = true;
    });
    await tick();
    expect(done).toBe(false);
    a.fail();
    await waiting;
    expect(done).toBe(true);
  });
});
