import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdminPasswordForm } from "@/components/admin-password-form";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("AdminPasswordForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("submits current and new password and shows a confirmation on success", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ ok: true }));
    const user = userEvent.setup();
    render(<AdminPasswordForm />);

    await user.type(screen.getByLabelText("Current password"), "smallcat");
    await user.type(screen.getByLabelText("New password"), "new-password-123");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByText("Password updated.")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "/api/admin/password",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ currentPassword: "smallcat", newPassword: "new-password-123" }),
      }),
    );
  });

  it("clears the fields after a successful change", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ ok: true }));
    const user = userEvent.setup();
    render(<AdminPasswordForm />);

    await user.type(screen.getByLabelText("Current password"), "smallcat");
    await user.type(screen.getByLabelText("New password"), "new-password-123");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    await screen.findByText("Password updated.");
    expect(screen.getByLabelText("Current password")).toHaveValue("");
    expect(screen.getByLabelText("New password")).toHaveValue("");
  });

  it("shows an error and re-enables the form when the current password is wrong", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ error: "Current password is incorrect." }, 401));
    const user = userEvent.setup();
    render(<AdminPasswordForm />);

    await user.type(screen.getByLabelText("Current password"), "wrong");
    await user.type(screen.getByLabelText("New password"), "new-password-123");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByText("Current password is incorrect.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change password" })).toBeEnabled();
  });

  it("blocks submission of a new password under 8 characters without calling fetch", async () => {
    const user = userEvent.setup();
    render(<AdminPasswordForm />);

    await user.type(screen.getByLabelText("Current password"), "smallcat");
    await user.type(screen.getByLabelText("New password"), "short");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(screen.getByText("New password must be at least 8 characters.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("blocks submission of an empty current password without calling fetch", async () => {
    const user = userEvent.setup();
    render(<AdminPasswordForm />);

    await user.type(screen.getByLabelText("New password"), "new-password-123");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(screen.getByText("Enter your current password.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("prevents a second request while the first is pending", async () => {
    vi.mocked(fetch).mockReturnValue(new Promise<Response>(() => undefined));
    const user = userEvent.setup();
    render(<AdminPasswordForm />);

    await user.type(screen.getByLabelText("Current password"), "smallcat");
    await user.type(screen.getByLabelText("New password"), "new-password-123");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(screen.getByRole("button", { name: "Saving" })).toBeDisabled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
