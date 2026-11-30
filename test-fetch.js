fetch('http://localhost:3000/api/extract', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text: 'Hello' })
})
.then(res => console.log('Status:', res.status))
.catch(err => console.error(err.message));
