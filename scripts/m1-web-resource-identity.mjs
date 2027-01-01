export const runLabel = 'org.stdu.m1.run';
export const proofLabel = 'org.stdu.m1.proof';
export const proof = 'web-https';

export function validImageIdentity(image, ledger) {
  return Boolean(
    ledger.image &&
    /^sha256:[0-9a-f]{64}$/.test(ledger.image) &&
    image?.Id === ledger.image &&
    image.Config?.Labels?.[runLabel] === ledger.run &&
    image.Config?.Labels?.[proofLabel] === proof &&
    image.RepoTags?.length === 1 &&
    image.RepoTags[0] === ledger.tag,
  );
}

export function validContainerIdentity(container, ledger) {
  return Boolean(
    ledger.container &&
    /^[0-9a-f]{64}$/.test(ledger.container) &&
    ledger.image &&
    container?.Id === ledger.container &&
    container.Image === ledger.image &&
    container.Name === '/' + ledger.name &&
    container.Config?.Labels?.[runLabel] === ledger.run &&
    container.Config?.Labels?.[proofLabel] === proof,
  );
}
