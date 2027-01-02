/** Run only through the user's authorized HQ runtime/CLI. The script reads
 * the existing installation and immutable product identifiers; no secrets,
 * order IDs, personal data, stock changes or fulfillment writes are emitted. */
import { getShopifyAdminAccessToken, shopifyAdminAuthConfigFromEnv } from '../lib/shopify/admin-access-token';
import { CATSHOME_RUNTIME_DOMAIN, probeCatshomeRuntime } from '../lib/shopify/catshome-runtime-probe';

async function main() {
  const auth=shopifyAdminAuthConfigFromEnv();
  if(auth.domain.trim().toLowerCase()!==CATSHOME_RUNTIME_DOMAIN) {
    console.error('STOP: HQ Shopify store mismatch.');
    process.exitCode=1; return;
  }
  try {
    const token=await getShopifyAdminAccessToken(auth);
    const result=await probeCatshomeRuntime({domain:auth.domain,token});
    console.log(JSON.stringify(result));
    if(!result.prerequisitesVerified)process.exitCode=1;
  } catch {
    console.error('STOP: existing HQ Shopify readonly verification did not pass.');
    process.exitCode=1;
  }
}
void main();
