import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PasswordForm } from "@/components/password-form";

const refresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("PasswordForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    refresh.mockReset();
  });

  it("shows a hint that the name is only used for notes", () => {
    render(<PasswordForm />);

    expect(screen.getByText("(this is just used for notes)")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveAccessibleDescription(
      "(this is just used for notes)",
    );
  });

  it("submits the name and password and refreshes the page on success", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ ok: true }));
    const user = userEvent.setup();
    render(<PasswordForm />);

    await user.type(screen.getByLabelText("Name"), "Jamie Rivera");
    await user.type(screen.getByLabelText("Password"), "letmein");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetch).toHaveBeenCalledWith(
      "/api/auth/login",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ password: "letmein", name: "Jamie Rivera" }),
      }),
    );
  });

  it("shows an error and re-enables the form after a wrong password", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ error: "Incorrect password." }, 401));
    const user = userEvent.setup();
    render(<PasswordForm />);

    await user.type(screen.getByLabelText("Name"), "Jamie Rivera");
    await user.type(screen.getByLabelText("Password"), "wrong");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Incorrect password.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("blocks submission of an empty name without calling fetch", async () => {
    const user = userEvent.setup();
    render(<PasswordForm />);

    await user.type(screen.getByLabelText("Password"), "letmein");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(screen.getByText("Enter your name.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("blocks submission of an empty password without calling fetch", async () => {
    const user = userEvent.setup();
    render(<PasswordForm />);

    await user.type(screen.getByLabelText("Name"), "Jamie Rivera");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(screen.getByText("Enter the call desk password.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("prevents a second request while the first is pending", async () => {
    vi.mocked(fetch).mockReturnValue(new Promise<Response>(() => undefined));
    const user = userEvent.setup();
    render(<PasswordForm />);

    await user.type(screen.getByLabelText("Name"), "Jamie Rivera");
    await user.type(screen.getByLabelText("Password"), "letmein");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(screen.getByRole("button", { name: "Signing in" })).toBeDisabled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
