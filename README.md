# Avian Core dashboard

A small web dashboard for an Avian Core node: synchronisation, peers, mempool, the latest blocks with the algorithm that mined each, and the network hashrate and difficulty of X16RT and MinotaurX. It is the page the [Avian Core app for umbrelOS](https://github.com/AvianNetwork/umbrel-app-store) opens to.

Plain Node.js, no npm packages. The browser never talks to the node: `server.js` makes only read-only RPC calls (`getblockchaininfo`, `getnetworkinfo`, `getpeerinfo`, `getmempoolinfo`, `getmininginfo`, `uptime`, `getnettotals`, `getblockcount`, `getblockhash`, `getblockheader`) and serves the results to the page in `public/`.

The dashboard has no login of its own. Run it behind something that has one (umbrelOS puts its own login in front of every app), or only on a network you trust: its Connect tab shows the node's RPC credentials.

## Running

```sh
docker run -d -p 3000:3000 \
  -e RPC_HOST=avian-node -e RPC_PORT=7896 -e RPC_USER=avian -e RPC_PASS=change-me \
  ghcr.io/aviannetwork/avian-core-ui:1.0.0
```

| Variable | Default | Meaning |
|---|---|---|
| `RPC_HOST`, `RPC_PORT` | `127.0.0.1`, `7896` | Where the node's RPC is |
| `RPC_USER`, `RPC_PASS` | empty | RPC credentials |
| `P2P_PORT` | `7895` | Shown as the node's P2P port on the Connect tab |
| `PORT` | `3000` | Port the dashboard listens on |

Without Docker: `node server.js` with Node.js 18 or later.

Images are published to `ghcr.io/aviannetwork/avian-core-ui:<version>` by the `Publish image` workflow.

## Licence

The code is MIT, see [LICENSE](LICENSE). The Inter font in `public/fonts` is under the SIL Open Font License (`Inter-LICENSE.txt`). The Avian logomarks in `public/` are brand assets of the Avian Network; see https://brand.avn.network for how they may be used.
