import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CopyCommand } from "@/components/copy-command";

describe("CopyCommand", () => {
  it("copies the command", async () => {
    const user = userEvent.setup();
    render(<CopyCommand command="npm run hello" />);

    await user.click(screen.getByRole("button", { name: "Copy command" }));

    expect(await navigator.clipboard.readText()).toBe("npm run hello");
    expect(screen.getByRole("status")).toHaveTextContent("Copied");
  });

  it("says so when the browser won't copy", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    render(<CopyCommand command="npm run hello" />);

    await user.click(screen.getByRole("button", { name: "Copy command" }));

    expect(screen.getByRole("status")).toHaveTextContent("Couldn't copy");
  });
});
