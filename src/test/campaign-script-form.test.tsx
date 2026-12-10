import { Editor } from "@tiptap/react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CallScriptContent } from "@/phonebank/components/call-script";
import { callScriptExtensions } from "@/phonebank/components/call-script-editor";
import { CampaignScriptForm } from "@/phonebank/components/campaign-script-form";
import { CALL_SCRIPT } from "@/phonebank/lib/call-script";

const script = "**Hi {first name}!**\n\n- One\n- Two";

// jsdom can't type into a contenteditable, so edits go through the editor
// Tiptap attaches to its element.
async function editor(): Promise<Editor> {
  const box = await screen.findByRole("textbox", { name: "Script" });
  return (box as HTMLElement & { editor: Editor }).editor;
}

function preview() {
  return screen.getByRole("region", { name: "What volunteers see" });
}

function savedScript() {
  const init = vi.mocked(fetch).mock.calls[0][1] as RequestInit;
  return JSON.parse(init.body as string).callScript;
}

describe("CampaignScriptForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
  });

  it("saves the script untouched when nothing was edited", async () => {
    const table = "| a | b |\n| - | - |\n| 1 | 2 |";
    render(<CampaignScriptForm campaignId="c1" callScript={table} />);
    await editor();

    await userEvent.click(screen.getByRole("button", { name: "Save call script" }));

    expect(savedScript()).toBe(table);
    expect(await screen.findByText("Call script saved.")).toBeInTheDocument();
  });

  it("shows edits in the preview and saves them as Markdown", async () => {
    render(<CampaignScriptForm campaignId="c1" callScript={script} />);
    const edited = await editor();

    act(() => void edited.commands.insertContentAt(edited.state.doc.content.size, "<p>Thanks <em>again</em></p>"));

    expect(within(preview()).getByText("again").tagName).toBe("EM");
    await userEvent.click(screen.getByRole("button", { name: "Save call script" }));
    expect(savedScript()).toContain("**Hi {first name}!**");
    expect(savedScript()).toContain("Thanks *again*");
  });

  it("formats the selection from the toolbar", async () => {
    render(<CampaignScriptForm campaignId="c1" callScript="Hello" />);
    const edited = await editor();
    act(() => void edited.commands.selectAll());

    await userEvent.click(screen.getByRole("button", { name: "Bold" }));

    expect(within(preview()).getByText("Hello").tagName).toBe("STRONG");
    expect(screen.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");
  });

  it("links the selection, filling in https, without submitting the form", async () => {
    render(<CampaignScriptForm campaignId="c1" callScript="Donate" />);
    const edited = await editor();
    act(() => void edited.commands.selectAll());

    await userEvent.click(screen.getByRole("button", { name: "Link" }));
    await userEvent.type(screen.getByLabelText("Link address"), "example.ca/donate{Enter}");

    expect(within(preview()).getByRole("link", { name: "Donate" })).toHaveAttribute(
      "href",
      "https://example.ca/donate",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  // Editing one word converts the whole script to rich text and back, so
  // everything else has to come out the way volunteers saw it before.
  it.each([
    ["the original script", CALL_SCRIPT],
    ["numbered and nested lists", "1. a\n2. b\n   - c\n   - d"],
    ["line breaks", "one\ntwo\n\nthree  \nfour"],
    ["literal symbols", "\\*not bold\\* [If yes] snake_case 2 \\* 3"],
    ["a link inside emphasis", "*[If yes: [example.ca](https://example.ca)]*"],
  ])("keeps %s the same through the editor", (_name, markdown) => {
    const instance = new Editor({
      extensions: callScriptExtensions,
      content: markdown,
      contentType: "markdown",
    });
    const html = (value: string) =>
      renderToStaticMarkup(<CallScriptContent script={value} />).replace(/\s+/g, " ");

    expect(html(instance.getMarkdown())).toBe(html(markdown));
    instance.destroy();
  });
});
