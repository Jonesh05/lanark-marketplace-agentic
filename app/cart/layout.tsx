import { WalletProvider } from "@/components/providers/wallet-provider"

/**
 * Cart route layout mounts WalletProvider so buyers can settle directly
 * via MiniPay / x402 / Wallet without leaving their checkout summary.
 */
export default function CartLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return <WalletProvider>{children}</WalletProvider>
}
