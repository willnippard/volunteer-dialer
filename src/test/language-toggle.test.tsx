import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LanguageToggle } from "@/components/language-toggle";

const refresh = vi.fn();
const setLocale = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));

vi.mock("@/lib/i18n/actions", () => ({
  setLocale: (...args: unknown[]) => setLocale(...args),
}));

describe("LanguageToggle", () => {
  beforeEach(() => {
    refresh.mockReset();
    setLocale.mockReset().mockResolvedValue(undefined);
  });

  it("marks the current locale as active", () => {
    render(<LanguageToggle currentLocale="en" />);

    expect(screen.getByRole("button", { name: "EN" }).className).toContain("is-active");
    expect(screen.getByRole("button", { name: "FR" }).className).not.toContain("is-active");
  });

  it("switches locale and refreshes the page on click", async () => {
    const user = userEvent.setup();
    render(<LanguageToggle currentLocale="en" />);

    await user.click(screen.getByRole("button", { name: "FR" }));

    expect(setLocale).toHaveBeenCalledWith("fr");
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("does nothing when clicking the already-active locale", async () => {
    const user = userEvent.setup();
    render(<LanguageToggle currentLocale="en" />);

    await user.click(screen.getByRole("button", { name: "EN" }));

    expect(setLocale).not.toHaveBeenCalled();
  });
});
