import { describe, expect, it } from "bun:test";
import { useEffect, useState } from "react";
import { useTestDom } from "./dom";

let windowWhenRead: string | undefined;

/** Like the credit balance: reads a response and sets state without checking whether it is still mounted. */
function Reader() {
  const [value, setValue] = useState("");
  useEffect(() => {
    const body = new ReadableStream({ async start(controller) {
      await new Promise(resolve => setTimeout(resolve, 30));
      controller.enqueue(new TextEncoder().encode('"late"')); controller.close();
    } });
    void new Response(body).json().then(late => { windowWhenRead = typeof window; setValue(late as string); });
  }, []);
  return <p>{value}</p>;
}

describe("useTestDom", () => {
  describe("a test that ends while a response is still being read", () => {
    const dom = useTestDom();
    it("renders", () => { expect(dom.render(<Reader />).container.textContent).toBe(""); });
  });

  it("keeps the DOM globals until that response is read, then removes them", async () => {
    expect(typeof window).toBe("undefined");
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(windowWhenRead).toBe("object");
  });
});
