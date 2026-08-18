import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignInForm } from "@/components/sign-in-form";

const genericMessage = "If that address is approved, a sign-in link is on its way.";

describe("SignInForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("shows the generic confirmation after a valid request", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ message: genericMessage }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const user = userEvent.setup();
    render(<SignInForm />);

    await user.type(screen.getByLabelText("Email address"), "Volunteer@Example.ca ");
    await user.click(screen.getByRole("button", { name: "Email me a sign-in link" }));

    expect(await screen.findByText(genericMessage)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "/api/auth/magic-link",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ email: "volunteer@example.ca" }),
      }),
    );
  });

  it("gives local guidance for a malformed address without sending it", async () => {
    const user = userEvent.setup();
    render(<SignInForm />);

    await user.type(screen.getByLabelText("Email address"), "not-an-email");
    await user.click(screen.getByRole("button", { name: "Email me a sign-in link" }));

    expect(screen.getByText("Enter a complete email address.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("prevents a second request while the first is pending", async () => {
    vi.mocked(fetch).mockReturnValue(new Promise<Response>(() => undefined));
    const user = userEvent.setup();
    render(<SignInForm />);

    await user.type(screen.getByLabelText("Email address"), "volunteer@example.ca");
    await user.click(screen.getByRole("button", { name: "Email me a sign-in link" }));

    expect(screen.getByRole("button", { name: "Sending sign-in link" })).toBeDisabled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
