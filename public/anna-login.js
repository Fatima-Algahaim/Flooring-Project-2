const form = document.getElementById('anna-login');
const message = document.getElementById('login-message');
const submit = form.querySelector('button');

form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    message.textContent = '';
    try {
        const response = await fetch('/api/anna/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.fromEntries(new FormData(form)))
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.message);
        location.assign('/admin/');
    } catch (error) {
        message.textContent = error.message;
    } finally {
        form.elements.password.value = '';
        submit.disabled = false;
    }
});
