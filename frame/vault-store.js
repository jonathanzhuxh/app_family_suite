/**
 * Family Suite vault storage adapter and structural fingerprint helper.
 * Wraps the shared vault-store-core with the jz-family-vault-v1 localStorage key.
 */
import { parseVault } from './vault.js?v=64';
import { createVaultStore } from '/frame/vault-store-core.js?v=64';

export function fingerprint(vault) {
  if (!vault) return null;
  const userParts = (vault.users || []).map((u) => {
    const pks = (u.passkeys || []).map((p) => p.box.iv).join(',');
    return `${u.member}:${u.password.box.iv}:${pks}`;
  });
  return [vault.content.iv, ...userParts].join('|');
}

export const { saveLocalVault, readLocalVault, readPublishedVault } = createVaultStore({
  localKey: 'jz-family-vault-v1',
  publishedPath: '/auth/vault.json',
  parseVault,
  errorLabel: 'Unable to read family vault',
});
