server:
  BindAddress: 0.0.0.0:4180
upstreamConfig:
  upstreams:
    - id: aveia
      path: /
      uri: http://aveia:3000/
      passHostHeader: true
      proxyWebSockets: true
      flushInterval: 1s
      timeout: 1800s
injectRequestHeaders:
  - name: X-Auth-Request-Email
    values:
      - claimSource:
          claim: email
  - name: X-Auth-Request-Preferred-Username
    values:
      - claimSource:
          claim: name
providers:
  - id: google
    provider: google
    clientID: __GOOGLE_CLIENT_ID__
    clientSecret: __GOOGLE_CLIENT_SECRET__
    oidcConfig:
      audienceClaims:
        - aud
      emailClaim: email
      groupsClaim: groups
      userIDClaim: email
      insecureSkipNonce: true
    loginURLParameters:
      - name: approval_prompt
        default:
          - force
