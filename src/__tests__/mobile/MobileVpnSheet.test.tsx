/** The phone's VPN sheet: which action each state offers, and where it leads. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VpnSheet } from "../../../mobile-web/src/screens/VpnSheet";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const row = (over: Record<string, unknown>) => ({ id: "v1", name: "work.ovpn", state: "off", can_restart: false, ended: null, ...over });

function serve(list: unknown, post?: { status: number; body: unknown }) {
  const mock = vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST" && post
    ? new Response(JSON.stringify(post.body), { status: post.status })
    : new Response(JSON.stringify(list), { status: 200 }));
  vi.stubGlobal("fetch", mock);
  return mock;
}

describe("VpnSheet", () => {
  it("connects a tunnel that is down in the tab the desktop opened", async () => {
    const mock = serve({ connect: "terminal", configs: [row({ ended: "inactive" })] }, { status: 201, body: { tab: { id: "t1", label: "OpenVPN" } } });
    const onTab = vi.fn();
    render(<VpnSheet onClose={() => {}} onTab={onTab} />);
    const button = await screen.findByRole("button", { name: "Connect work.ovpn" });
    await act(async () => { fireEvent.click(button); });
    await vi.waitFor(() => expect(onTab).toHaveBeenCalledWith(expect.objectContaining({ id: "t1" })));
    const post = mock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post![1]!.body))).toMatchObject({ action: "connect", id: "v1" });
  });

  it("offers Restart for a connected tunnel and no Connect beside it", async () => {
    serve({ connect: "terminal", configs: [row({ state: "connected", can_restart: true }), row({ id: "v2", name: "home.ovpn" })] });
    render(<VpnSheet onClose={() => {}} onTab={() => {}} />);
    await screen.findByRole("button", { name: "Restart work.ovpn" });
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
  });

  it("offers nothing while the tunnel reconnects by itself", async () => {
    serve({ connect: "terminal", configs: [row({ state: "reconnecting" })] });
    render(<VpnSheet onClose={() => {}} onTab={() => {}} />);
    await screen.findByText("Reconnecting…");
    expect(screen.queryByRole("button", { name: /work\.ovpn/ })).toBeNull();
  });

  it("says why a phone without shells cannot connect", async () => {
    serve({ connect: "shells_off", configs: [row({})] });
    render(<VpnSheet onClose={() => {}} onTab={() => {}} />);
    await screen.findByText(/needs shells on this phone/);
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
  });

  it("shows a refusal under its row", async () => {
    serve({ connect: "direct", configs: [row({})] }, { status: 409, body: { error: "needs_login" } });
    render(<VpnSheet onClose={() => {}} onTab={() => {}} />);
    const button = await screen.findByRole("button", { name: "Connect work.ovpn" });
    await act(async () => { fireEvent.click(button); });
    await screen.findByText(/not saved on the desktop/);
  });
});
