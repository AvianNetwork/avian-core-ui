# Avian Core dashboard

A small web dashboard for an Avian Core node: synchronisation, peers, mempool, the latest blocks with the algorithm that mined each, and the network hashrate and difficulty of X16RT and MinotaurX. It is the page the [Avian Core app for umbrelOS](https://github.com/AvianNetwork/umbrel-app-store) opens to.

Plain Node.js, no npm packages. The browser never talks to the node: `server.js` makes only read-only RPC calls (`getblockchaininfo`, `getnetworkinfo`, `getpeerinfo`, `getmempoolinfo`, `getmininginfo`, `uptime`, `getnettotals`, `getblockcount`, `getblockhash`, `getblockheader`, `getbestblockhash`, `waitfornewblock`) and serves the results to the page in `public/`. The one exception is `stop`, which the Settings tab uses to restart the node.

The Charts tab shows the last 24 hours or 7 days: hashrate and difficulty of each algorithm, blocks found by each against the 30 second target, and transactions. The server reads the headers of the last 7 days the first time the tab is opened (about 20,000 blocks, read in batches of 1,000), keeps them in memory and adds each new block. Hashrate is estimated from the difficulty of the blocks found.

The top card is a globe with a line from the node to each of its peers. The node's own spot comes from the public address its peers report seeing it at (`addrlocal` in `getpeerinfo`). Locations are by country only: `geo.js` looks each address up in a table shipped in the image, so no address is sent anywhere. Peers on Tor, I2P or a private network are not drawn.

The dashboard has no login of its own. Run it behind something that has one (umbrelOS puts its own login in front of every app), or only on a network you trust. It never sends the RPC password to the browser.

## Running

```sh
docker run -d -p 3000:3000 \
  -e RPC_HOST=avian-node -e RPC_PORT=7896 -e RPC_USER=avian -e RPC_PASS=change-me \
  ghcr.io/aviannetwork/avian-core-ui:1.5.1
```

| Variable | Default | Meaning |
|---|---|---|
| `RPC_HOST`, `RPC_PORT` | `127.0.0.1`, `7896` | Where the node's RPC is |
| `RPC_USER`, `RPC_PASS` | empty | RPC credentials |
| `P2P_PORT` | `7895` | Shown as the node's P2P port on the Connect tab |
| `PORT` | `3000` | Port the dashboard listens on |
| `SETTINGS_DIR` | none | Switches on the Settings tab, which writes `settings.conf` here |
| `RUN_AS` | `1000:1000` | When started as root: the user and group the server drops to, after giving them `SETTINGS_DIR` |
| `TRUSTED_PROXY` | none | Where the proxy in front of the dashboard connects from, as comma-separated host names or `gateway` (the container's default gateway); only requests from it may change settings |

## Settings

The Settings tab changes a few node settings: incoming connections, maximum connections, blocks only, the daily upload limit, the database cache, the mempool size and the transaction index. Saving writes them to `$SETTINGS_DIR/settings.conf` and stops the node over RPC. The [node image](https://github.com/AvianNetwork/avian-core-docker) reads that file at each start and starts `aviand` again after a stop over RPC, so the change takes effect within a minute or two.

Changing settings needs a JSON request from the page's own origin and, with `TRUSTED_PROXY` set, a connection from that proxy. The Umbrel app sets `gateway,avian-core_app_proxy_1`: umbrelOS 1.x runs the proxy with the Umbrel login on the host, so its requests arrive from the Docker network's gateway, and older versions ran it as a container of that name. Other containers on the same Docker network can reach the dashboard directly, without the login, but connect from their own addresses.

Without Docker: `node server.js` with Node.js 18 or later.

Images are published to `ghcr.io/aviannetwork/avian-core-ui:<version>` by the `Publish image` workflow.

## Map data

`public/globe-land.json`, `geo/countries.json` and `geo/ip-country.bin.gz` are built by `tools/build-geo.js` from:

- [DB-IP IP to Country Lite](https://db-ip.com/db/download/ip-to-country-lite), `dbip-country-lite-YYYY-MM.csv.gz`, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The page credits DB-IP as the licence requires.
- [Natural Earth](https://www.naturalearthdata.com) `ne_110m_land.geojson` and `ne_50m_admin_0_countries.geojson` from [nvkelso/natural-earth-vector](https://github.com/nvkelso/natural-earth-vector), public domain.

To refresh the IP data, download the month's file and run:

```sh
node tools/build-geo.js dbip-country-lite-YYYY-MM.csv.gz ne_110m_land.geojson ne_50m_admin_0_countries.geojson
```

The current table is from December 2026.

## Licence

The code is MIT, see [LICENSE](LICENSE). The IP to country data is from DB-IP under CC BY 4.0 (see above). The Inter font in `public/fonts` is under the SIL Open Font License (`Inter-LICENSE.txt`). The Avian logomarks in `public/` are brand assets of the Avian Network; see https://brand.avn.network for how they may be used.
