const en = {
  addToList: {
    ariaLabel: "Agregar al carrito",
    adding: "Agregando…",
    added: "Agregado a tu carrito",
    addFailed: "No pudimos agregar el producto",
    networkError: "Revisa tu conexión e inténtalo de nuevo",
    addButton: "Agregar"
  },
  hero: {
    preline: "Comercios independientes · LANARK",
    title: "Tu próxima compra empieza en una tienda",
    subtitle: "Explora productos, compara precios publicados y compra directamente a cada comercio.",
    ctaPrimary: "Explorar productos",
    ctaSecondary: "Publicar productos"
  },
  fallback: {
    noDescription: "El comercio aún no agregó una descripción.",
    noImage: "Fotografía no disponible",
    anonymousShop: "Comercio"
  },
  productCard: {
    soldOut: "Agotado",
    inStock: "{count} disponibles"
  },
  cart: {
    navLabel: "Carrito",
    title: "Tu carrito",
    subtitle: "Revisa los productos y el total antes de crear tu pedido.",
    empty: "Tu carrito está vacío.",
    emptyCta: "Explorar productos",
    byStore: "Vendido por",
    unit: "por unidad",
    qty: "Cantidad",
    remove: "Quitar",
    subtotal: "Subtotal",
    storeTotal: "Total del comercio",
    grandTotal: "Total",
    shippingLabel: "Dirección de entrega",
    shippingPlaceholder: "Calle, ciudad e indicaciones para la entrega",
    checkout: "Crear pedido",
    placing: "Creando tu pedido…",
    needAddress: "Agrega una dirección de entrega.",
    orderError: "No pudimos crear el pedido. Inténtalo de nuevo.",
    orderOk: "Pedido creado. Continúa con la confirmación del pago.",
    singleVendorNote: "Cada pedido corresponde a un solo comercio."
  },
  store: {
    by: "Vendido por",
    viewStore: "Ver tienda",
    products: "productos",
    empty: "Esta tienda no tiene productos activos por ahora.",
    back: "Volver al marketplace",
    seeAll: "Ver todo",
    product: "producto",
    tile: {
      soldOut: "Agotado",
      unavailable: "No disponible",
      lastOne: "Queda 1",
      left: "Quedan",
      available: "Disponible",
      fixedPrice: "Precio fijo",
      discount: "de descuento",
      viewStore: "Ver la tienda"
    },
    rail: {
      seeAllLead: "Ver los",
      productsOf: "Productos de",
      available: "Productos disponibles",
      backToAisle: "Ver en pasillo"
    },
    page: {
      aisle: "Pasillo",
      aisleOne: "pasillo",
      aisleMany: "pasillos",
      aisleIndex: "Pasillos de la tienda",
      offers: "Ofertas de la casa",
      offersShort: "Ofertas",
      offersEyebrow: "Con descuento",
      rest: "Más de la tienda",
      restShort: "Más",
      everything: "Toda la tienda",
      prep: "Preparación",
      minutes: "min",
      hours: "h"
    }
  },
  favorites: {
    add: "Guardar en favoritos",
    remove: "Quitar de favoritos",
    error: "No pudimos actualizar tus favoritos.",
    navLabel: "Favoritos",
    title: "Tus favoritos",
    subtitle: "Productos que guardaste para comprar después.",
    empty: "Aún no tienes favoritos.",
    emptyCta: "Explorar el marketplace"
  },
  wallet: {
    liveBalance: "Saldo disponible",
    gasBalance: "Gas (CELO)",
    network: "Red",
    refresh: "Actualizar",
    loading: "Cargando…",
    connectToRead: "conecta para ver",
    waitingShopkeeper:
      "Aún no has recibido USDm. Tu saldo aumenta al liquidarse cada venta; si usas MiniPay no necesitas CELO para pagar gas.",
    waitingClient:
      "Tu saldo en USDm respalda tus compras con protección en garantía. En MiniPay la red cubre o descuenta el gas en el mismo USDm."
  }
} as const;

export default en;
