#!/usr/bin/env node
/**
 * A minimal HTTP proxy (CONNECT for https, plain forwarding for http), bound
 * to localhost. update.sh runs it on the development machine and hands it to
 * the exhibit machine through an ssh tunnel, so that `git pull` and
 * `yarn install` there go out over this machine's internet connection.
 *
 *   node update-proxy.mjs <port>
 */
import http from 'node:http'
import net from 'node:net'

const port = Number(process.argv[2] || 18473)

const server = http.createServer((req, res) => {
	let url
	try {
		url = new URL(req.url)
	} catch {
		res.writeHead(400).end('proxy requests only')
		return
	}
	const headers = {...req.headers}
	delete headers['proxy-connection']
	const up = http.request(
		{host: url.hostname, port: url.port || 80, path: url.pathname + url.search, method: req.method, headers},
		r => {
			res.writeHead(r.statusCode, r.headers)
			r.pipe(res)
		}
	)
	up.on('error', e => res.writeHead(502).end(String(e.message)))
	req.pipe(up)
})

server.on('connect', (req, client, head) => {
	const {hostname, port: p} = new URL(`http://${req.url}`)
	const up = net.connect(Number(p) || 443, hostname, () => {
		client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
		if (head.length) up.write(head)
		up.pipe(client)
		client.pipe(up)
	})
	up.on('error', () => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'))
	client.on('error', () => up.destroy())
})

server.listen(port, '127.0.0.1')
