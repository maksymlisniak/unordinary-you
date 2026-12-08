import { describe, expect, it } from "bun:test";
import { useTestDom } from "../../../test/dom";
import { SignInPreparationButton } from "./PreservedSignIn";

const dom = useTestDom();
describe("sign-in preparation", () => {
  it("opens sign-in only after the draft is saved", async () => {
    let release!: () => void;
    const saving = new Promise<void>((resolve) => { release = resolve; });
    const urls: string[] = [];
    const view = dom.render(<SignInPreparationButton className="" prepare={() => saving} open={(url) => urls.push(url)}>Sign in</SignInPreparationButton>);
    dom.fireEvent.click(view.getByRole("button", { name: "Sign in" }));
    expect(urls).toEqual([]);
    expect((view.getByRole("button", { name: /preparing/i }) as HTMLButtonElement).disabled).toBe(true);
    release();
    await view.findByRole("button", { name: "Sign in" });
    expect(urls).toEqual(["http://localhost:4321/"]);
  });
  it("shows an error and does not redirect when storage fails", async () => {
    let opened = false;
    const view = dom.render(<SignInPreparationButton className="" prepare={async () => { throw new Error("storage unavailable"); }} open={() => { opened = true; }}>Sign in</SignInPreparationButton>);
    dom.fireEvent.click(view.getByRole("button", { name: "Sign in" }));
    expect(await view.findByRole("alert")).toBeDefined();
    expect(opened).toBe(false);
  });
});
