import { describe, expect, it } from "vitest";
import {
  describeConnection,
  describeTarget,
  detachCredentialIfRetargeted,
  findMissingServerField,
  isSameServerTarget,
  isSameTarget,
  type ServerConnection,
} from "./connections";

const picked: ServerConnection = {
  engine: "mysql",
  host: "db.internal",
  port: 3306,
  database: "shop",
  user: "app",
  sslMode: "prefer",
  credentialId: "graft-shared",
};

describe("server targets", () => {
  it("ignores the host's case, the TLS mode and the credential", () => {
    expect(
      isSameServerTarget(picked, { ...picked, host: "DB.Internal", sslMode: "require", credentialId: undefined }),
    ).toBe(true);
    expect(isSameServerTarget(picked, { ...picked, port: 3307 })).toBe(false);
  });

  it("tells two databases apart whatever the engine", () => {
    const file = { engine: "sqlite" as const, path: "/staging/app.db" };
    const sameNameElsewhere = { ...file, path: "/production/app.db" };
    expect(isSameTarget(file, { ...file })).toBe(true);
    expect(isSameTarget(file, sameNameElsewhere)).toBe(false);
    expect(isSameTarget(file, picked)).toBe(false);
    expect(isSameTarget(picked, { ...picked, sslMode: "require", credentialId: "graft-other" })).toBe(true);
    expect(isSameTarget(picked, { ...picked, host: "db.production" })).toBe(false);
    expect(describeTarget(file)).not.toBe(describeTarget(sameNameElsewhere));
  });

  it("keeps the shared password while the picked connection is only tweaked", () => {
    expect(detachCredentialIfRetargeted({ ...picked, sslMode: "require" }, picked).credentialId).toBe("graft-shared");
  });

  it("stops sharing the password once the connection points elsewhere", () => {
    expect(detachCredentialIfRetargeted({ ...picked, user: "admin" }, picked).credentialId).toBeUndefined();
  });

  it("leaves a connection that was not picked from the list alone", () => {
    expect(detachCredentialIfRetargeted({ ...picked, user: "admin" }, null).credentialId).toBe("graft-shared");
  });
});

describe("SSH tunnels", () => {
  const bastion = { host: "bastion.example", port: 22, user: "deploy" };

  it("treats the same private host behind two bastions as two servers", () => {
    const tunnelled = { ...picked, ssh: bastion };
    expect(isSameServerTarget(tunnelled, { ...tunnelled, ssh: { ...bastion, host: "BASTION.example" } })).toBe(true);
    expect(isSameServerTarget(tunnelled, { ...tunnelled, ssh: { ...bastion, host: "other-vpc" } })).toBe(false);
    expect(isSameServerTarget(tunnelled, picked)).toBe(false);
  });

  it("names the bastion and checks its fields", () => {
    expect(describeConnection({ ...picked, ssh: bastion })).toBe("app@db.internal:3306/shop via bastion.example");
    expect(findMissingServerField({ ...picked, ssh: { ...bastion, user: " " } })).toBe("Enter the SSH user.");
    expect(findMissingServerField({ ...picked, ssh: bastion })).toBeNull();
  });
});
