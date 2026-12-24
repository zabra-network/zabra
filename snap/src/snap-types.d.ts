// Ambient type declarations mirroring `@metamask/snaps-sdk` so `snap/` typechecks
// cleanly offline before publishing/installing npm dependencies.
declare interface SnapRequest {
  method: string;
  params?: Record<string, unknown>;
}

declare interface SnapRpcArgs {
  origin: string;
  request: SnapRequest;
}

declare const snap: {
  request(args: {
    method: "snap_getEntropy";
    params: { version: 1; salt: string };
  }): Promise<string>;
  request(args: {
    method: "snap_dialog";
    params: {
      type: "confirmation";
      content: {
        type: "panel";
        children: Array<{ type: "heading" | "text" | "copyable"; value: string }>;
      };
    };
  }): Promise<boolean>;
};
