INSERT INTO templates (id, owner_id, folder_id, name, context, sections, title_keywords, builtin, is_default)
VALUES
  (
    '00000000-0000-4000-8000-000000000001',
    NULL,
    NULL,
    'Reunião de time',
    'Reunião de trabalho de um time da Árvore. O que importa é o que ficou decidido, quem faz o quê e o que ficou sem resposta.',
    '[
      {"title": "Decisões", "instruction": "O que o grupo decidiu, em frases diretas. Só entra o que foi de fato fechado na conversa."},
      {"title": "Próximos passos", "instruction": "O que cada pessoa ficou de fazer. Comece pelo nome da pessoa em negrito e inclua o prazo quando ele foi dito."},
      {"title": "Ficou em aberto", "instruction": "Perguntas e pontos que apareceram e terminaram sem resposta ou sem dono."}
    ]'::jsonb,
    '{}',
    true,
    true
  ),
  (
    '00000000-0000-4000-8000-000000000002',
    NULL,
    NULL,
    'Entrevista',
    'Conversa com uma pessoa de fora do time, para ouvir e aprender. Preserve o que a pessoa disse com as palavras dela e não tire conclusões que ela não tirou.',
    '[
      {"title": "Quem é a pessoa", "instruction": "Quem é, o que faz e em que contexto usa ou conhece o que está sendo discutido."},
      {"title": "O que ela contou", "instruction": "Os fatos, hábitos e histórias que a pessoa trouxe, na ordem em que apareceram."},
      {"title": "Dores e pedidos", "instruction": "O que a incomoda, o que falta e o que ela pediu, com a intensidade com que falou."},
      {"title": "Frases para guardar", "instruction": "Falas literais que resumem bem o ponto de vista da pessoa, entre aspas."}
    ]'::jsonb,
    '{entrevista}',
    true,
    false
  )
ON CONFLICT (id) DO NOTHING;
