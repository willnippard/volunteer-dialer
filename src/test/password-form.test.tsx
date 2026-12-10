import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PasswordForm, REMEMBERED_NAME_KEY } from "@/components/password-form";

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
    window.localStorage.clear();
  });

  it("asks volunteers to use the same name each time", () => {
    render(<PasswordForm />);

    expect(screen.getByText("(use the same name each time)")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveAccessibleDescription(
      "(use the same name each time)",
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

    expect(screen.getByText("Enter the phone bank password.")).toBeInTheDocument();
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

  it("remembers the volunteer's name after a volunteer sign-in", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ ok: true, role: "volunteer", name: "Jamie Rivera" }));
    const user = userEvent.setup();
    render(<PasswordForm />);

    await user.type(screen.getByLabelText("Name"), "jamie rivera");
    await user.type(screen.getByLabelText("Password"), "letmein");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    // The stored name is the one the server settled on, not the raw typing.
    expect(window.localStorage.getItem(REMEMBERED_NAME_KEY)).toBe("Jamie Rivera");
  });

  it("does not remember a name for a staff sign-in", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ ok: true, role: "staff", name: "Ada" }));
    const user = userEvent.setup();
    render(<PasswordForm />);

    await user.type(screen.getByLabelText("Name"), "Ada");
    await user.type(screen.getByLabelText("Password"), "letmein");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(window.localStorage.getItem(REMEMBERED_NAME_KEY)).toBeNull();
  });

  it("pre-fills the remembered name and clears it on \"Not you?\"", async () => {
    window.localStorage.setItem(REMEMBERED_NAME_KEY, "Jamie Rivera");
    const user = userEvent.setup();
    render(<PasswordForm />);

    expect(await screen.findByDisplayValue("Jamie Rivera")).toBeInTheDocument();
    expect(screen.getByText(/Welcome back, Jamie Rivera\./)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Not you?" }));

    expect(screen.getByLabelText("Name")).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Not you?" })).not.toBeInTheDocument();
    expect(window.localStorage.getItem(REMEMBERED_NAME_KEY)).toBeNull();
  });

  describe("choosing a name", () => {
    async function signInAs(name: string) {
      const user = userEvent.setup();
      render(<PasswordForm />);
      await user.type(screen.getByLabelText("Name"), name);
      await user.type(screen.getByLabelText("Password"), "letmein");
      await user.click(screen.getByRole("button", { name: "Sign in" }));
      return user;
    }

    function lastBody() {
      const calls = vi.mocked(fetch).mock.calls;
      return JSON.parse(String(calls[calls.length - 1][1]?.body));
    }

    it("re-posts with the picked suggestion's volunteer id", async () => {
      vi.mocked(fetch)
        .mockResolvedValueOnce(
          json({
            status: "choose-name",
            suggestions: [{ volunteerId: "v-1", displayName: "Jamie Rivera", onRoster: false }],
            allowNew: true,
            roster: null,
          }),
        )
        .mockResolvedValueOnce(json({ ok: true, role: "volunteer", name: "Jamie Rivera" }));
      const user = await signInAs("Jamie R");

      expect(await screen.findByRole("heading", { name: "Is one of these you?" })).toBeInTheDocument();
      expect(refresh).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "Jamie Rivera" }));

      await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
      expect(lastBody()).toEqual({ password: "letmein", name: "Jamie R", volunteerId: "v-1" });
      expect(window.localStorage.getItem(REMEMBERED_NAME_KEY)).toBe("Jamie Rivera");
    });

    it("re-posts with createNew when the volunteer says they are new", async () => {
      vi.mocked(fetch)
        .mockResolvedValueOnce(
          json({
            status: "choose-name",
            suggestions: [{ volunteerId: "v-1", displayName: "Jamie Rivera", onRoster: false }],
            allowNew: true,
            roster: null,
          }),
        )
        .mockResolvedValueOnce(json({ ok: true, role: "volunteer", name: "Jamie R" }));
      const user = await signInAs("Jamie R");

      await user.click(await screen.findByRole("button", { name: "I’m new — use “Jamie R”" }));

      await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
      expect(lastBody()).toEqual({ password: "letmein", name: "Jamie R", createNew: true });
    });

    it("lists each name once when a roster campaign also has suggestions", async () => {
      const jamie = { volunteerId: "v-1", displayName: "Jamie Rivera", onRoster: true };
      vi.mocked(fetch).mockResolvedValueOnce(
        json({ status: "choose-name", suggestions: [jamie], allowNew: false, roster: [jamie] }),
      );
      await signInAs("Jamie");

      expect(await screen.findAllByRole("button", { name: "Jamie Rivera" })).toHaveLength(1);
    });

    it("filters a roster campaign's list by the search box and has no \"I'm new\" option", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        json({
          status: "choose-name",
          suggestions: [],
          allowNew: false,
          roster: [
            { volunteerId: "v-1", displayName: "Jamie Rivera", onRoster: true },
            { volunteerId: "v-2", displayName: "Priya Shah", onRoster: true },
          ],
        }),
      );
      const user = await signInAs("Someone");

      expect(await screen.findByText("Not listed? Ask your organizer to add you.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /I’m new/ })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Jamie Rivera" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Priya Shah" })).toBeInTheDocument();

      await user.type(screen.getByLabelText("Find your name"), "pri");

      expect(screen.queryByRole("button", { name: "Jamie Rivera" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Priya Shah" })).toBeInTheDocument();

      await user.clear(screen.getByLabelText("Find your name"));
      await user.type(screen.getByLabelText("Find your name"), "zzz");
      expect(screen.getByText("No names match.")).toBeInTheDocument();

      vi.mocked(fetch).mockResolvedValueOnce(json({ ok: true, role: "volunteer", name: "Priya Shah" }));
      await user.clear(screen.getByLabelText("Find your name"));
      await user.click(screen.getByRole("button", { name: "Priya Shah" }));

      await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
      expect(lastBody()).toEqual({ password: "letmein", name: "Someone", volunteerId: "v-2" });
    });
  });
});
