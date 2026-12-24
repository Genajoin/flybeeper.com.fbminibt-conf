import type { UserModule } from '~/types'

/**
 * `/update/firmware` without a SKU has no page of its own — it is only the
 * prerendered shell for `/update/firmware/<sku>` and used to open blank.
 */
export const install: UserModule = ({ isClient, router }) => {
  if (!isClient)
    return
  router.beforeEach(to => /^\/update\/firmware\/?$/.test(to.path) ? '/update' : true)
}
