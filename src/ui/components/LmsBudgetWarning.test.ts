// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LmsBudgetWarning } from "./LmsBudgetWarning.js";

vi.mock("../../nock/sige.js", () => ({
  sigeSpendEnabled: () => true,
}));

describe("LmsBudgetWarning", () => {
  it("warns that exhausted stateful LMS spends cost about 3× and asks for a new account on the same seed", () => {
    const html = renderToStaticMarkup(
      createElement(LmsBudgetWarning, { exhausted: true })
    );
    expect(html).toMatch(/exhausted its stateful LMS signatures/);
    expect(html).toMatch(/3× higher/);
    expect(html).toMatch(/Add a new account from this seed/);
    expect(html).toMatch(/recovery phrase stays the same/);
    expect(html).not.toMatch(/re-import/);
  });

  it("stays hidden while LMS budget remains", () => {
    const html = renderToStaticMarkup(
      createElement(LmsBudgetWarning, { exhausted: false, locked: false })
    );
    expect(html).toBe("");
  });
});
