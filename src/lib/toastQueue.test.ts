import { describe, expect, it } from "vitest";
import { createToastQueue, type ToastState } from "./toastQueue";

const err = (title: string): ToastState => ({ title, variant: "error", duration: 12000 });
const ok = (title: string): ToastState => ({ title, variant: "success" });

/** The queue with a log of what it handed to the screen. */
function setup() {
  const shown: (string | null)[] = [];
  const q = createToastQueue((t) => shown.push(t?.title ?? null));
  const last = () => shown[shown.length - 1];
  return { q, shown, last };
}

describe("toast queue", () => {
  it("routine news waits behind an error until the error has been read", () => {
    const { q, shown } = setup();
    q.push(err("标注文件损坏"));
    q.push(ok("已自动校正 40 处接缝"));
    expect(shown).toEqual(["标注文件损坏"]);
    expect(q.current()?.title).toBe("标注文件损坏");
    q.dismiss();
    expect(shown).toEqual(["标注文件损坏", "已自动校正 40 处接缝"]);
    q.dismiss();
    expect(shown).toEqual(["标注文件损坏", "已自动校正 40 处接缝", null]);
    expect(q.current()).toBeNull();
  });

  it("a second error waits its turn, and does not drop the routine news behind it", () => {
    // the bug this file exists for: stepping to the second error used to
    // throw away the routine toast that was queued after it
    const { q, last } = setup();
    q.push(err("接缝配置文件损坏"));
    q.push(err("标注文件损坏"));
    q.push(ok("已自动校正 40 处接缝"));
    expect(last()).toBe("接缝配置文件损坏");
    q.dismiss();
    expect(last()).toBe("标注文件损坏");
    q.dismiss();
    expect(last()).toBe("已自动校正 40 处接缝");
    q.dismiss();
    expect(last()).toBeNull();
  });

  it("only the latest routine news is kept, while every error is", () => {
    const { q, last } = setup();
    q.push(err("first"));
    q.push(ok("news 1"));
    q.push(ok("news 2"));
    q.push(err("second"));
    q.push(err("third"));
    const order: (string | null)[] = [];
    do {
      q.dismiss();
      order.push(last());
    } while (q.current());
    expect(order).toEqual(["second", "third", "news 2", null]);
  });

  it("routine news on screen is replaced by whatever comes next, error or not", () => {
    const { q, shown } = setup();
    q.push(ok("news 1"));
    q.push(ok("news 2"));
    q.push(err("damaged"));
    expect(shown.map((t) => t)).toEqual(["news 1", "news 2", "damaged"]);
  });

  it("keeps at most six errors waiting", () => {
    const { q, shown } = setup();
    q.push(err("0"));
    for (let i = 1; i <= 10; i++) q.push(err(String(i)));
    q.dismiss();
    expect(q.current()?.title).toBe("1");
    expect(shown).toHaveLength(2);
    for (let i = 0; i < 6; i++) q.dismiss();
    expect(q.current()).toBeNull();
    expect(shown).toHaveLength(8);
  });

  it("closing when nothing waits just closes", () => {
    const { q, shown } = setup();
    q.push(ok("news"));
    q.dismiss();
    q.dismiss();
    expect(shown).toEqual(["news", null]);
  });
});
