/* DAMAN 1.6.4 - سلوك الصفحات القانونية */
(function(){
  var r=document.documentElement,b=document.getElementById('theme-btn');
  function icon(){ if(b) b.innerHTML='<i class="fa-solid '+(r.classList.contains('dark')?'fa-sun':'fa-moon')+'"></i>'; }
  icon();
  if(b) b.addEventListener('click',function(){
    r.classList.toggle('dark');
    try{localStorage.setItem('daman-theme',r.classList.contains('dark')?'dark':'light')}catch(e){}
    icon();
  });
  var toc=document.getElementById('toc');
  if(toc) toc.addEventListener('click',function(e){ if(e.target.closest('a')) toc.open=false; });
})();
